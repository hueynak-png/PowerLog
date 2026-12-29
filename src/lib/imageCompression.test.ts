import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

import {
  MAX_RAW_IMAGE_BYTES,
  ImageCompressionError,
  compressWebImageFile,
  computeResizedDimensions,
  estimateBase64DecodedBytes,
  isSupportedImageFile,
  stripDataUrlPrefix,
} from './imageCompression';

/**
 * 构造伪 File 对象，避免在测试进程中真实分配 25MB+ 的二进制数据。
 * compressWebImageFile 的错误校验分支只依赖 type / name / size。
 */
function createFakeFile(options: {
  type?: string | null;
  name?: string | null;
  size?: number;
}): File {
  return {
    type: options.type ?? '',
    name: options.name ?? '',
    size: options.size ?? 1024,
  } as unknown as File;
}

async function expectCompressionError(
  promise: Promise<unknown>
): Promise<ImageCompressionError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ImageCompressionError);
    return error as ImageCompressionError;
  }
  throw new Error('期望 compressWebImageFile 抛出 ImageCompressionError，但 Promise 被 resolve');
}

describe('ImageCompressionError', () => {
  it('保留 name / code / message 且是 Error 子类', () => {
    const error = new ImageCompressionError('NOT_AN_IMAGE', '请选择图片文件');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ImageCompressionError);
    expect(error.name).toBe('ImageCompressionError');
    expect(error.code).toBe('NOT_AN_IMAGE');
    expect(error.message).toBe('请选择图片文件');
  });
});

describe('isSupportedImageFile', () => {
  describe('标准图片 MIME', () => {
    it.each([
      ['image/jpeg', 'photo.jpg'],
      ['image/png', 'photo.png'],
      ['image/webp', 'photo.webp'],
      ['image/heic', 'photo.heic'],
    ])('MIME %s 判定为可处理图片', (type: string, name: string) => {
      expect(isSupportedImageFile({ type, name })).toBe(true);
    });

    it('MIME 大小写与首尾空白不影响判定', () => {
      expect(isSupportedImageFile({ type: ' IMAGE/JPEG ', name: 'photo.JPG' })).toBe(true);
      expect(isSupportedImageFile({ type: 'Image/Heic', name: 'photo.HEIC' })).toBe(true);
    });

    it('无文件名的图片 MIME 依然判定为可处理图片', () => {
      expect(isSupportedImageFile({ type: 'image/jpeg', name: '' })).toBe(true);
      expect(isSupportedImageFile({ type: 'image/png' })).toBe(true);
    });
  });

  describe('安卓空 MIME / 通用二进制 MIME + 后缀兜底', () => {
    it('空 MIME + 合法后缀判定为图片', () => {
      expect(isSupportedImageFile({ type: '', name: 'IMG_20261225.jpg' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'IMG_20261225.JPEG' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'capture.png' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'capture.webp' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'capture.heic' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'capture.heif' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: 'scan.avif' })).toBe(true);
    });

    it('application/octet-stream + 合法后缀判定为图片', () => {
      expect(
        isSupportedImageFile({ type: 'application/octet-stream', name: 'photo.heic' })
      ).toBe(true);
      expect(
        isSupportedImageFile({ type: 'application/octet-stream', name: 'photo.jpg' })
      ).toBe(true);
    });

    it('安卓空 MIME 且无文件名时交给解码兜底（返回 true）', () => {
      expect(isSupportedImageFile({ type: '', name: '' })).toBe(true);
      expect(isSupportedImageFile({ type: '', name: '   ' })).toBe(true);
      expect(isSupportedImageFile({ type: undefined, name: undefined })).toBe(true);
      expect(isSupportedImageFile({})).toBe(true);
      expect(isSupportedImageFile({ type: null, name: null })).toBe(true);
    });

    it('application/octet-stream 且无文件名时不视为图片', () => {
      expect(isSupportedImageFile({ type: 'application/octet-stream', name: '' })).toBe(false);
    });
  });

  describe('非图片文件', () => {
    it.each([
      ['application/pdf', 'report.pdf'],
      ['video/mp4', 'clip.mp4'],
      ['text/plain', 'note.txt'],
    ])('明确的非图片 MIME %s 判定为 false', (type: string, name: string) => {
      expect(isSupportedImageFile({ type, name })).toBe(false);
    });

    it('空 MIME + 非图片后缀判定为 false', () => {
      expect(isSupportedImageFile({ type: '', name: 'report.pdf' })).toBe(false);
      expect(isSupportedImageFile({ type: '', name: 'clip.mp4' })).toBe(false);
      expect(isSupportedImageFile({ type: '', name: 'archive.zip' })).toBe(false);
      expect(isSupportedImageFile({ type: '', name: 'noextension' })).toBe(false);
    });

    it('application/octet-stream + 非图片后缀判定为 false', () => {
      expect(isSupportedImageFile({ type: 'application/octet-stream', name: 'report.pdf' })).toBe(
        false
      );
    });
  });
});

describe('computeResizedDimensions', () => {
  it('4000×3000 限制到 1024 长边得到 1024×768', () => {
    expect(computeResizedDimensions(4000, 3000, 1024)).toEqual({ width: 1024, height: 768 });
  });

  it('3000×4000 竖图限制到 1024 长边得到 768×1024', () => {
    expect(computeResizedDimensions(3000, 4000, 1024)).toEqual({ width: 768, height: 1024 });
  });

  it('800×600 已小于 1024 时保持原尺寸且不放大', () => {
    expect(computeResizedDimensions(800, 600, 1024)).toEqual({ width: 800, height: 600 });
    expect(computeResizedDimensions(1024, 768, 1024)).toEqual({ width: 1024, height: 768 });
  });

  it('正方形大图按长边等比缩放', () => {
    expect(computeResizedDimensions(4096, 4096, 1024)).toEqual({ width: 1024, height: 1024 });
    expect(computeResizedDimensions(4096, 4096, 800)).toEqual({ width: 800, height: 800 });
  });

  it('极端比例（横幅）不会产生 0 高度', () => {
    const result = computeResizedDimensions(100000, 1, 1024);
    expect(result).toEqual({ width: 1024, height: 1 });
    expect(result.height).toBeGreaterThanOrEqual(1);
  });

  it('极端比例（竖幅）不会产生 0 宽度', () => {
    const result = computeResizedDimensions(1, 100000, 1024);
    expect(result).toEqual({ width: 1, height: 1024 });
    expect(result.width).toBeGreaterThanOrEqual(1);
  });

  it('窄条比例（如 10000×10）缩放后最小边仍至少为 1', () => {
    const result = computeResizedDimensions(10000, 10, 1024);
    expect(result.width).toBe(1024);
    expect(result.height).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(result.height)).toBe(true);
  });

  it('非法尺寸输入（NaN / 0 / 负数 / Infinity）返回至少 1 的有限整数', () => {
    expect(computeResizedDimensions(NaN, NaN, 1024)).toEqual({ width: 1, height: 1 });
    expect(computeResizedDimensions(0, 0, 1024)).toEqual({ width: 1, height: 1 });
    expect(computeResizedDimensions(-4000, -3000, 1024)).toEqual({ width: 1, height: 1 });
    expect(computeResizedDimensions(Infinity, 100, 1024)).toEqual({ width: 1, height: 100 });
    expect(computeResizedDimensions(100, -Infinity, 1024)).toEqual({ width: 100, height: 1 });
  });

  it('非法 maxEdge（NaN / 0 / 负数）时不缩放且不产生 NaN', () => {
    expect(computeResizedDimensions(2000, 1000, NaN)).toEqual({ width: 2000, height: 1000 });
    expect(computeResizedDimensions(2000, 1000, 0)).toEqual({ width: 2000, height: 1000 });
    expect(computeResizedDimensions(2000, 1000, -100)).toEqual({ width: 2000, height: 1000 });
    expect(computeResizedDimensions(2000, 1000, Infinity)).toEqual({ width: 2000, height: 1000 });
  });

  it('所有输出宽高均为有限正整数', () => {
    const cases: Array<[number, number, number]> = [
      [4000, 3000, 1024],
      [3000, 4000, 1024],
      [800, 600, 1024],
      [100000, 1, 1024],
      [1, 100000, 1024],
      [3333, 1777, 900],
      [1, 1, 1024],
      [7000, 7000, 1],
      [NaN, 5000, 1024],
      [5000, 0, 1024],
      [5000, 5000, NaN],
    ];

    for (const [width, height, maxEdge] of cases) {
      const result = computeResizedDimensions(width, height, maxEdge);
      expect(Number.isFinite(result.width)).toBe(true);
      expect(Number.isFinite(result.height)).toBe(true);
      expect(Number.isInteger(result.width)).toBe(true);
      expect(Number.isInteger(result.height)).toBe(true);
      expect(result.width).toBeGreaterThanOrEqual(1);
      expect(result.height).toBeGreaterThanOrEqual(1);
      expect(Number.isNaN(result.width)).toBe(false);
      expect(Number.isNaN(result.height)).toBe(false);
    }
  });
});

describe('estimateBase64DecodedBytes', () => {
  it.each([
    ['', 0],
    ['   \n\t  ', 0],
    ['AA==', 1],
    ['AAA=', 2],
    ['AAAA', 3],
    ['AA', 1],
    ['AAA', 2],
    ['AAAAAA', 4],
    ['=', 0],
    ['==', 0],
    ['AA==\n', 1],
    ['AA==\r\n', 1],
    ['aGVsbG8gd29ybGQ=', 11],
    ['/9j/4AAQSkZJRgABAQAAAQABAAD/', 21],
  ])('估算 %p 的解码字节数为 %i', (input: string, expected: number) => {
    expect(estimateBase64DecodedBytes(input)).toBe(expected);
  });

  it('尾部带 == 与带 = 的 padding 处理互不干扰', () => {
    const withDoublePadding = estimateBase64DecodedBytes('QUJDRA==');
    const withSinglePadding = estimateBase64DecodedBytes('QUJDREU=');
    const withoutPadding = estimateBase64DecodedBytes('QUJDREU');

    // 'ABCD' -> 4 字节；'ABCDE' -> 5 字节；无 padding 时 floor 估算为 5。
    expect(withDoublePadding).toBe(4);
    expect(withSinglePadding).toBe(5);
    expect(withoutPadding).toBe(5);
  });

  it('空字符串与纯空白始终返回 0（不返回负数）', () => {
    expect(estimateBase64DecodedBytes('')).toBe(0);
    expect(estimateBase64DecodedBytes('\n\n')).toBe(0);
    expect(estimateBase64DecodedBytes('=')).toBeGreaterThanOrEqual(0);
  });
});

describe('stripDataUrlPrefix', () => {
  it('去除 data:image/jpeg;base64, 前缀', () => {
    expect(stripDataUrlPrefix('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe(
      '/9j/4AAQSkZJRg=='
    );
  });

  it('去除 data:image/webp;base64, 前缀', () => {
    expect(stripDataUrlPrefix('data:image/webp;base64,UklGRhIAAABXRUJQ')).toBe(
      'UklGRhIAAABXRUJQ'
    );
  });

  it('去除 data:image/png;base64, 前缀', () => {
    expect(stripDataUrlPrefix('data:image/png;base64,iVBORw0KGgo=')).toBe('iVBORw0KGgo=');
  });

  it('前缀匹配大小写不敏感且支持附加参数', () => {
    expect(stripDataUrlPrefix('DATA:IMAGE/JPEG;BASE64,abc')).toBe('abc');
    expect(stripDataUrlPrefix('data:image/jpeg;charset=utf-8;base64,abc')).toBe('abc');
  });

  it('纯 Base64 字符串原样返回', () => {
    expect(stripDataUrlPrefix('/9j/4AAQSkZJRg==')).toBe('/9j/4AAQSkZJRg==');
    expect(stripDataUrlPrefix('')).toBe('');
  });

  it('可与 estimateBase64DecodedBytes 组合使用', () => {
    const dataUrl = 'data:image/jpeg;base64,aGVsbG8gd29ybGQ=';
    expect(estimateBase64DecodedBytes(stripDataUrlPrefix(dataUrl))).toBe(11);
  });
});

describe('compressWebImageFile 错误校验', () => {
  const documentHolder = globalThis as unknown as { document?: unknown };
  let installedDocumentStub = false;

  beforeAll(() => {
    // 错误校验分支要求非 SSR 环境；若测试环境为纯 node，则注入最小 document 桩。
    if (typeof documentHolder.document === 'undefined') {
      documentHolder.document = {};
      installedDocumentStub = true;
    }
  });

  afterAll(() => {
    if (installedDocumentStub) {
      delete documentHolder.document;
    }
  });

  describe('NOT_AN_IMAGE', () => {
    it('传入 application/pdf 文件时抛出 NOT_AN_IMAGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(createFakeFile({ type: 'application/pdf', name: 'report.pdf' }))
      );
      expect(error.code).toBe('NOT_AN_IMAGE');
      expect(error.name).toBe('ImageCompressionError');
      expect(error.message).toContain('图片');
    });

    it('传入 text/plain 文件时抛出 NOT_AN_IMAGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(createFakeFile({ type: 'text/plain', name: 'note.txt' }))
      );
      expect(error.code).toBe('NOT_AN_IMAGE');
    });

    it('传入 video/mp4 文件时抛出 NOT_AN_IMAGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(createFakeFile({ type: 'video/mp4', name: 'clip.mp4' }))
      );
      expect(error.code).toBe('NOT_AN_IMAGE');
    });

    it('空 MIME + 非图片后缀时抛出 NOT_AN_IMAGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(createFakeFile({ type: '', name: 'report.pdf' }))
      );
      expect(error.code).toBe('NOT_AN_IMAGE');
    });

    it('非图片校验优先于大小校验（超大 PDF 仍抛 NOT_AN_IMAGE）', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(
          createFakeFile({
            type: 'application/pdf',
            name: 'huge-report.pdf',
            size: 26 * 1024 * 1024,
          })
        )
      );
      expect(error.code).toBe('NOT_AN_IMAGE');
    });
  });

  describe('FILE_TOO_LARGE', () => {
    it('传入 26MB 图片文件时抛出 FILE_TOO_LARGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(
          createFakeFile({
            type: 'image/jpeg',
            name: 'IMG_20261225.jpg',
            size: 26 * 1024 * 1024,
          })
        )
      );
      expect(error.code).toBe('FILE_TOO_LARGE');
      expect(error.message).toContain('25MB');
    });

    it('刚好超过 MAX_RAW_IMAGE_BYTES 1 字节时抛出 FILE_TOO_LARGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(
          createFakeFile({
            type: 'image/png',
            name: 'screenshot.png',
            size: MAX_RAW_IMAGE_BYTES + 1,
          })
        )
      );
      expect(error.code).toBe('FILE_TOO_LARGE');
    });

    it('安卓 application/octet-stream + 合法后缀且超大时抛出 FILE_TOO_LARGE', async () => {
      const error = await expectCompressionError(
        compressWebImageFile(
          createFakeFile({
            type: 'application/octet-stream',
            name: 'photo.heic',
            size: 26 * 1024 * 1024,
          })
        )
      );
      expect(error.code).toBe('FILE_TOO_LARGE');
    });

    it('安卓空 MIME 且无文件名的超大文件按大小拦截（FILE_TOO_LARGE）', async () => {
      // isSupportedImageFile 对该输入返回 true（交给解码兜底），因此会进入大小校验分支。
      const error = await expectCompressionError(
        compressWebImageFile(
          createFakeFile({
            type: '',
            name: '',
            size: MAX_RAW_IMAGE_BYTES + 1024,
          })
        )
      );
      expect(error.code).toBe('FILE_TOO_LARGE');
    });
  });

  describe('UNSUPPORTED（非浏览器环境）', () => {
    const canSimulateMissingDocument = (): boolean => installedDocumentStub;

    it('缺少 document 时抛出 UNSUPPORTED', async () => {
      if (!canSimulateMissingDocument()) {
        // jsdom 等环境下无法移除 document，跳过该断言路径。
        return;
      }

      const stashedDocument = documentHolder.document;
      delete documentHolder.document;

      try {
        const error = await expectCompressionError(
          compressWebImageFile(createFakeFile({ type: 'image/jpeg', name: 'photo.jpg' }))
        );
        expect(error.code).toBe('UNSUPPORTED');
      } finally {
        documentHolder.document = stashedDocument;
      }
    });
  });
});
