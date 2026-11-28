// Clipboard images only. No uploads, persistence, remote URLs or clipboard reads.
export const IA_MAX_IMAGES = 2;
export const IA_IMAGE_MAX_BYTES = 600 * 1024;

export function imageLayout(width, height) {
    if (!(width > 0 && height > 0) || width * height > 30_000_000) throw new Error('La captura es demasiado grande. Pegá un recorte del pedido.');
    const scale = Math.min(1, 2048 / Math.max(width, height), Math.sqrt(1_200_000 / (width * height)));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function compressClipboardImage(file, doc, win) {
    if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) {
        throw new Error('Pegá una captura PNG, JPEG o WebP de hasta 15 MB.');
    }
    let bitmap, originalUrl;
    try {
        if (win.createImageBitmap) bitmap = await win.createImageBitmap(file);
        else {
            originalUrl = win.URL.createObjectURL(file);
            bitmap = await new Promise((resolve, reject) => {
                const img = new win.Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error('No se pudo leer la captura.'));
                img.src = originalUrl;
            });
        }
        let { width, height } = imageLayout(bitmap.width, bitmap.height);
        const canvas = doc.createElement('canvas');
        let blob;
        for (let resize = 0; resize < 3; resize++) {
            canvas.width = width; canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
            ctx.drawImage(bitmap, 0, 0, width, height);
            for (const quality of [0.86, 0.75, 0.65]) {
                blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
                if (blob && blob.size <= IA_IMAGE_MAX_BYTES) break;
            }
            if (blob && blob.size <= IA_IMAGE_MAX_BYTES) break;
            width = Math.max(1, Math.round(width * 0.8)); height = Math.max(1, Math.round(height * 0.8));
        }
        if (!blob || blob.size > IA_IMAGE_MAX_BYTES) throw new Error('La captura pesa demasiado. Pegá un recorte más pequeño.');
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new win.FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('No se pudo preparar la captura.'));
            reader.readAsDataURL(blob);
        });
        return { mediaType: 'image/jpeg', data: dataUrl.split(',')[1], previewUrl: win.URL.createObjectURL(blob), bytes: blob.size };
    } catch (error) {
        // Native decoder errors can contain file details. Return static errors only.
        if (/^(La captura|Pegá |No se pudo)/.test(error?.message || '')) throw error;
        throw new Error('No se pudo leer la captura. Probá pegando otra imagen.');
    } finally {
        bitmap?.close?.();
        if (originalUrl) win.URL.revokeObjectURL(originalUrl);
    }
}
