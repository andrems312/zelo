import { MAX_ATTACHMENT_BYTES } from '@zelo/shared';

/** Lado maior das fotos depois de reduzidas: nítido o bastante para ler uma etiqueta. */
const MAX_SIDE = 2048;
const JPEG_QUALITY = 0.85;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export const ACCEPT_ATTR = 'image/jpeg,image/png,image/webp,application/pdf,image/heic,image/heif';

export class FileRejected extends Error {}

/**
 * Prepara um arquivo para envio.
 *
 * Fotos são redimensionadas e regravadas em JPEG no próprio aparelho: o envio fica
 * de 10 a 20 vezes menor e os metadados (EXIF) somem, inclusive a localização GPS
 * que o celular grava em cada foto. PDFs vão como estão.
 */
export async function prepareFile(file: File): Promise<{ blob: Blob; name: string }> {
  if (file.type === 'application/pdf') {
    if (file.size > MAX_ATTACHMENT_BYTES) throw new FileRejected(`"${file.name}" passa de 15 MB.`);
    return { blob: file, name: file.name };
  }
  if (!file.type.startsWith('image/')) {
    throw new FileRejected(`"${file.name}" não é foto nem PDF.`);
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Ex.: HEIC em navegadores que não sabem abrir. Se já for um formato aceito, envia como está.
    if (ACCEPTED.includes(file.type) && file.size <= MAX_ATTACHMENT_BYTES) return { blob: file, name: file.name };
    throw new FileRejected(`Não foi possível abrir "${file.name}". Tente tirar a foto em JPG.`);
  }

  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new FileRejected('Seu navegador não conseguiu processar a foto.');
  // Fundo branco: PNGs com transparência não ficam pretos no JPEG.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  if (!blob) throw new FileRejected(`Não foi possível processar "${file.name}".`);
  const base = file.name.replace(/\.[^.]+$/, '') || 'foto';
  return { blob, name: `${base}.jpg` };
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}
