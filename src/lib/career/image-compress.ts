import type { AgentImageAttachment } from './types';

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('解析图片尺寸失败'));
    img.src = src;
  });
}

/**
 * Compresses an uploaded or pasted image client-side (max dimension 1400px) so
 * screenshots/diagrams stay fast and well within API payload limits.
 */
export async function compressImageFileToAttachment(
  file: File | Blob,
  fallbackName = '截图.png',
): Promise<AgentImageAttachment> {
  const rawName = 'name' in file && typeof file.name === 'string' && file.name.trim()
    ? file.name.trim()
    : fallbackName;
  const rawType = (file.type || 'image/png').toLowerCase();
  const rawDataUrl = await readFileAsDataUrl(file);
  const id = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  try {
    const img = await loadHtmlImage(rawDataUrl);
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const targetW = Math.max(1, Math.round((img.width || 1) * scale));
    const targetH = Math.max(1, Math.round((img.height || 1) * scale));

    // Keep lightweight small PNG/WebP untouched when already within bounds
    if (scale === 1 && file.size <= 180 * 1024 && /^image\/(png|jpeg|webp|gif)$/i.test(rawType)) {
      return {
        id,
        name: rawName,
        mimeType: rawType,
        dataUrl: rawDataUrl,
        sizeBytes: file.size,
        width: targetW,
        height: targetH,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        id,
        name: rawName,
        mimeType: rawType,
        dataUrl: rawDataUrl,
        sizeBytes: file.size,
      };
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const outMime = rawType === 'image/png' && targetW * targetH <= 900_000 ? 'image/png' : 'image/jpeg';
    const compressedUrl = canvas.toDataURL(outMime, outMime === 'image/jpeg' ? 0.85 : undefined);
    const finalUrl = compressedUrl.length < rawDataUrl.length ? compressedUrl : rawDataUrl;
    const finalMime = finalUrl === compressedUrl ? outMime : rawType;

    return {
      id,
      name: rawName,
      mimeType: finalMime,
      dataUrl: finalUrl,
      sizeBytes: Math.round((finalUrl.length * 3) / 4),
      width: targetW,
      height: targetH,
    };
  } catch {
    return {
      id,
      name: rawName,
      mimeType: rawType,
      dataUrl: rawDataUrl,
      sizeBytes: file.size,
    };
  }
}
