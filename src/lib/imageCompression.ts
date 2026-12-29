export const MAX_RAW_IMAGE_BYTES = 25 * 1024 * 1024;
export const PRIMARY_MAX_EDGE = 1024;
export const PRIMARY_JPEG_QUALITY = 0.78;
export const FALLBACK_MAX_EDGE = 800;
export const FALLBACK_JPEG_QUALITY = 0.62;
export const TARGET_MAX_BASE64_CHARS = 900_000;

export type ImageCompressionErrorCode =
  | 'NOT_AN_IMAGE'
  | 'FILE_TOO_LARGE'
  | 'DECODE_FAILED'
  | 'UNSUPPORTED';

export class ImageCompressionError extends Error {
  readonly code: ImageCompressionErrorCode;

  constructor(code: ImageCompressionErrorCode, message: string) {
    super(message);
    this.name = 'ImageCompressionError';
    this.code = code;
    Object.setPrototypeOf(this, ImageCompressionError.prototype);
  }
}

export interface CompressedImageResult {
  /** 纯 Base64（不含 data:image/jpeg;base64, 前缀） */
  base64: string;
  mimeType: 'image/jpeg';
  /** 完整 data:image/jpeg;base64,... 用于缩略图展示 */
  previewDataUrl: string;
  /** 压缩后估算字节数 */
  sizeBytes: number;
  width: number;
  height: number;
}

const IMAGE_EXTENSION_RE = /\.(jpe?g|png|webp|heic|heif|bmp|gif|avif)$/i;

/**
 * 判断文件是否可能是图片。
 *
 * 关键兼容点：部分安卓系统浏览器 / WebView 拍照后返回的 MIME 为空串或
 * application/octet-stream，因此需要回退到文件名后缀判断。
 */
export function isSupportedImageFile(file: {
  type?: string | null;
  name?: string | null;
}): boolean {
  const rawType = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  const rawName = typeof file.name === 'string' ? file.name.trim() : '';

  if (rawType.startsWith('image/')) {
    return true;
  }

  // 安卓拍照 / 文件选择器兜底：MIME 为空或通用二进制类型时按扩展名判断。
  if (rawType === '' || rawType === 'application/octet-stream') {
    if (rawName.length > 0) {
      return IMAGE_EXTENSION_RE.test(rawName);
    }

    // 没有文件名且 MIME 为空时，允许尝试解码，由后续解码阶段最终兜底。
    return rawType === '';
  }

  // 明确是非图片 MIME，如 application/pdf、video/mp4、text/plain 等。
  return false;
}

/**
 * 按长边限制计算等比缩放后的目标尺寸。
 * 若原图长边已经不大于 maxEdge，则原样返回；所有尺寸至少为 1。
 */
export function computeResizedDimensions(
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const safeHeight = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const safeMaxEdge =
    Number.isFinite(maxEdge) && maxEdge > 0
      ? maxEdge
      : Math.max(safeWidth, safeHeight);

  const longEdge = Math.max(safeWidth, safeHeight);
  if (longEdge <= safeMaxEdge) {
    return { width: safeWidth, height: safeHeight };
  }

  const scale = safeMaxEdge / longEdge;
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

/**
 * 根据 Base64 字符串长度和尾部 padding 估算解码后的二进制字节数。
 */
export function estimateBase64DecodedBytes(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (clean.length === 0) {
    return 0;
  }

  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * 去除 data:image/...;base64, 前缀。
 */
export function stripDataUrlPrefix(dataUrl: string): string {
  return dataUrl.replace(/^data:image\/[^,]+;base64,/i, '');
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

interface RenderedJpeg {
  base64: string;
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    let settled = false;

    const cleanupHandlers = (): void => {
      image.onload = null;
      image.onerror = null;
    };

    image.onload = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupHandlers();

      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      if (!(width > 0 && height > 0)) {
        reject(new Error('Decoded image has zero dimensions'));
        return;
      }

      resolve(image);
    };

    image.onerror = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupHandlers();
      reject(new Error('Image element failed to load'));
    };

    image.src = src;
  });
}

/**
 * 优先通过 createImageBitmap 解码，避免安卓高像素图片走 Base64 字符串路径。
 * 若浏览器不支持 options 参数，则降级为 createImageBitmap(file)。
 */
async function tryDecodeWithCreateImageBitmap(
  file: File
): Promise<DecodedImageSource | null> {
  if (typeof createImageBitmap !== 'function') {
    return null;
  }

  let bitmap: ImageBitmap | null = null;

  try {
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      bitmap = await createImageBitmap(file);
    }

    const width = bitmap.width;
    const height = bitmap.height;

    if (!(width > 0 && height > 0)) {
      bitmap.close?.();
      return null;
    }

    const capturedBitmap = bitmap;
    return {
      source: capturedBitmap,
      width,
      height,
      release: () => {
        try {
          capturedBitmap.close?.();
        } catch {
          // 释放失败不影响主流程。
        }
      },
    };
  } catch {
    if (bitmap !== null) {
      try {
        bitmap.close?.();
      } catch {
        // 释放失败不影响主流程。
      }
    }
    return null;
  }
}

/**
 * 降级解码：object URL + HTMLImageElement。
 * 禁止使用 FileReader.readAsDataURL 直接读取大图，避免移动端内存峰值过高。
 */
async function decodeWithImageElement(file: File): Promise<DecodedImageSource> {
  const objectUrl = URL.createObjectURL(file);

  try {
    const image = await loadImageElement(objectUrl);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;

    return {
      source: image,
      width,
      height,
      release: () => {
        URL.revokeObjectURL(objectUrl);
        image.src = '';
      },
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new ImageCompressionError(
      'DECODE_FAILED',
      '图片解码失败，请尝试更换图片或浏览器'
    );
  }
}

async function decodeImageSource(file: File): Promise<DecodedImageSource> {
  const bitmapSource = await tryDecodeWithCreateImageBitmap(file);
  if (bitmapSource !== null) {
    return bitmapSource;
  }

  return decodeWithImageElement(file);
}

/**
 * 将解码后的图片渲染为 JPEG。
 * 使用白色背景避免透明 PNG 转 JPEG 后出现黑底，并在渲染后立即释放 canvas 显存。
 */
function renderToJpeg(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
  quality: number
): RenderedJpeg {
  const target = computeResizedDimensions(srcWidth, srcHeight, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;

  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    canvas.width = 0;
    canvas.height = 0;
    throw new ImageCompressionError(
      'UNSUPPORTED',
      '当前浏览器不支持 Canvas 2D 图片压缩'
    );
  }

  try {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(source, 0, 0, target.width, target.height);

    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    } catch {
      throw new ImageCompressionError(
        'UNSUPPORTED',
        '当前浏览器无法导出 JPEG 图片'
      );
    }

    if (!dataUrl.startsWith('data:image/jpeg')) {
      throw new ImageCompressionError('DECODE_FAILED', '图片压缩输出失败');
    }

    const base64 = stripDataUrlPrefix(dataUrl);
    if (base64.length === 0) {
      throw new ImageCompressionError('DECODE_FAILED', '图片压缩输出为空');
    }

    return {
      base64,
      dataUrl,
      width: target.width,
      height: target.height,
      sizeBytes: estimateBase64DecodedBytes(base64),
    };
  } finally {
    // 立即释放移动端 GPU 显存。
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 浏览器端图片压缩入口。
 * 双阶段自适应压缩：先使用主参数，若 Base64 仍超限则自动降档二次渲染。
 */
export async function compressWebImageFile(
  file: File
): Promise<CompressedImageResult> {
  if (typeof document === 'undefined') {
    throw new ImageCompressionError(
      'UNSUPPORTED',
      '当前运行环境不支持浏览器图片压缩'
    );
  }

  if (!isSupportedImageFile(file)) {
    throw new ImageCompressionError('NOT_AN_IMAGE', '请选择图片文件');
  }

  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new ImageCompressionError(
      'FILE_TOO_LARGE',
      '图片文件过大，请选择 25MB 以内的图片'
    );
  }

  let decoded: DecodedImageSource | null = null;

  try {
    decoded = await decodeImageSource(file);

    const primary = renderToJpeg(
      decoded.source,
      decoded.width,
      decoded.height,
      PRIMARY_MAX_EDGE,
      PRIMARY_JPEG_QUALITY
    );

    const finalRender =
      primary.base64.length > TARGET_MAX_BASE64_CHARS
        ? renderToJpeg(
            decoded.source,
            decoded.width,
            decoded.height,
            FALLBACK_MAX_EDGE,
            FALLBACK_JPEG_QUALITY
          )
        : primary;

    return {
      base64: finalRender.base64,
      mimeType: 'image/jpeg',
      previewDataUrl: finalRender.dataUrl,
      sizeBytes: finalRender.sizeBytes,
      width: finalRender.width,
      height: finalRender.height,
    };
  } catch (error) {
    if (error instanceof ImageCompressionError) {
      throw error;
    }

    throw new ImageCompressionError(
      'DECODE_FAILED',
      '图片处理失败，请尝试更换图片或浏览器'
    );
  } finally {
    if (decoded !== null) {
      try {
        decoded.release();
      } catch {
        // 释放失败不影响主流程。
      }
    }
  }
}
