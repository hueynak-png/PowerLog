/**
 * Browser Canvas + MediaRecorder exporter that composites a recorded lift video
 * with its calibrated barbell trajectory, velocity color-coding, and live VBT HUD
 * into a downloadable WebM or MP4 clip for sharing or coaching review.
 */

import type { FormAnalysisReport } from './types';

export interface ExportTrajectoryVideoOptions {
  video: HTMLVideoElement;
  report: FormAnalysisReport;
  title?: string;
  onProgress?: (percent: number) => void;
}

export interface ExportTrajectoryVideoResult {
  blob: Blob;
  mimeType: string;
  filename: string;
}

function pickSupportedMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function getTrajectoryExportExtension(): 'mp4' | 'webm' {
  return pickSupportedMimeType()?.startsWith('video/mp4') ? 'mp4' : 'webm';
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }

  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function isTrajectoryVideoExportSupported(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof MediaRecorder === 'undefined') return false;
  const probe = document.createElement('canvas');
  return typeof probe.captureStream === 'function';
}

export async function exportTrajectoryVideo({
  video,
  report,
  title = 'IronBase VBT',
  onProgress,
}: ExportTrajectoryVideoOptions): Promise<ExportTrajectoryVideoResult> {
  if (!isTrajectoryVideoExportSupported()) {
    throw new Error('当前浏览器暂不支持 Canvas MediaRecorder 视频导出（建议使用 Chrome / Edge / Safari 14.5+）。');
  }

  const mimeType = pickSupportedMimeType();
  const width = Math.min(1280, Math.max(480, video.videoWidth || 720));
  const height = Math.min(1280, Math.max(480, video.videoHeight || 1280));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for video export');
  }

  const prevTime = video.currentTime;
  const prevMuted = video.muted;
  const prevLoop = video.loop;
  const prevRate = video.playbackRate;

  const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Math.max(1, report.durationMs / 1000);
  const barPath = report.barPath ?? [];
  const metersPerPx = report.calibration?.metersPerPixel ?? null;

  const drawFrame = (currentTimeMs: number) => {
    ctx.drawImage(video, 0, 0, width, height);

    const sx = width / (video.videoWidth || width);
    const sy = height / (video.videoHeight || height);

    // Draw barbell path up to currentTimeMs
    const visiblePts = barPath.filter((p) => p.timestampMs <= currentTimeMs);
    if (visiblePts.length >= 2) {
      // Plumb reference line at first point
      const anchorX = visiblePts[0].x * sx;
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(anchorX, height * 0.12);
      ctx.lineTo(anchorX, height * 0.9);
      ctx.stroke();
      ctx.restore();

      for (let i = 1; i < visiblePts.length; i += 1) {
        const a = visiblePts[i - 1];
        const b = visiblePts[i];
        ctx.strokeStyle = b.phase === 'CONCENTRIC' ? '#3B82F6' : '#F59E0B';
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x * sx, a.y * sy);
        ctx.lineTo(b.x * sx, b.y * sy);
        ctx.stroke();
      }

      const tip = visiblePts[visiblePts.length - 1];
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(tip.x * sx, tip.y * sy, 14, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crisp bottom-left HUD pill
    const latest = visiblePts[visiblePts.length - 1];
    const liveMs =
      latest && metersPerPx
        ? `${Math.abs(latest.velocityPxPerSec * metersPerPx).toFixed(2)} m/s`
        : report.firstRepMcvMs != null
          ? `MCV ${report.firstRepMcvMs.toFixed(2)} m/s`
          : '';
    const vlText = report.velocityLossPct != null ? `VL ${report.velocityLossPct.toFixed(1)}%` : '';
    const hudLine = [title, `${report.repCount} reps`, liveMs, vlText].filter(Boolean).join(' · ');

    ctx.save();
    ctx.fillStyle = 'rgba(8, 10, 15, 0.78)';
    const pillH = 38;
    const pillW = Math.min(width - 28, Math.max(260, hudLine.length * 9 + 32));
    drawRoundedRectPath(ctx, 14, height - pillH - 14, pillW, pillH, 12);
    ctx.fill();
    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(hudLine, 26, height - pillH + 10);
    ctx.restore();
  };

  const stream = canvas.captureStream(30);
  let recorder: MediaRecorder | undefined;
  let rafId: number | null = null;
  let onEnded: (() => void) | undefined;
  try {
    const activeRecorder = new MediaRecorder(
      stream,
      mimeType ? { mimeType, videoBitsPerSecond: 3_500_000 } : { videoBitsPerSecond: 3_500_000 },
    );
    recorder = activeRecorder;
    video.muted = true;
    video.loop = false;
    video.playbackRate = 1;
    video.currentTime = 0;

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timeoutId);
        video.removeEventListener('seeked', done);
        resolve();
      };
      const timeoutId = setTimeout(done, 400);
      video.addEventListener('seeked', done, { once: true });
    });

    await video.play();

    const blob = await new Promise<Blob>((resolve, reject) => {
      const chunks: BlobPart[] = [];
      activeRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      activeRecorder.onstop = () => {
        resolve(new Blob(chunks, { type: mimeType || activeRecorder.mimeType || 'video/webm' }));
      };
      activeRecorder.onerror = () => reject(new Error('MediaRecorder failed while encoding trajectory video'));

      const finishRecording = () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        video.removeEventListener('ended', finishRecording);
        try {
          drawFrame(Math.round(durationSec * 1000));
          onProgress?.(100);
          activeRecorder.stop();
        } catch (error) {
          reject(error);
        }
      };
      onEnded = finishRecording;
      video.addEventListener('ended', onEnded, { once: true });

      const step = () => {
        try {
          if (video.ended || video.currentTime >= durationSec - 0.03) {
            finishRecording();
            return;
          }
          drawFrame(Math.round(video.currentTime * 1000));
          onProgress?.(Math.min(99, Math.round((video.currentTime / durationSec) * 100)));
          rafId = requestAnimationFrame(step);
        } catch (error) {
          reject(error);
        }
      };
      activeRecorder.start(100);
      rafId = requestAnimationFrame(step);
    });

    const ext = blob.type.startsWith('video/mp4') ? 'mp4' : 'webm';
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `ironbase-${report.liftFamily}-vbt-${dateStamp}.${ext}`;
    return { blob, mimeType: blob.type, filename };
  } finally {
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (onEnded) video.removeEventListener('ended', onEnded);
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } catch {
      // Still release the stream if stopping the recorder fails.
    }
    stream.getTracks().forEach((track) => track.stop());
    video.pause();
    video.muted = prevMuted;
    video.loop = prevLoop;
    video.playbackRate = prevRate;
    try {
      video.currentTime = prevTime;
    } catch {
      // ignore
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
