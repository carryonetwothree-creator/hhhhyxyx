/**
 * media.js — 媒体工具：拍照/相册选择、压缩、语音录制、内存播放
 * 对齐 Kotlin: MediaCompressor / VoiceRecorder / MemoryMedia（内存不落盘）
 *
 * PWA 在 iOS 上：选中的文件读入内存 Blob，压缩后 multipart 上传；
 * 播放用 objectURL（内存），不写 IndexedDB，符合"媒体不落盘"语义。
 */

/** 选择的图片压缩到最大边 <= maxSide，quality 质量，返回 Blob */
export async function compressImage(file, maxSide = 1280, quality = 0.8) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close && bitmap.close();
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** 压缩视频：PWA 端受 Safari 限制无法可靠重编码，直接上传原文件（后端/服务端不限大小时可优化） */
export async function prepareVideo(file) { return file; }

/**
 * 把 Blob 上传并组装 SendMessageBody 的媒体字段
 * 返回 {mediaUrl, fileName, fileSize, durationMs}
 */
export async function uploadMedia(api, blob, fileName, type) {
  const fd = new FormData();
  fd.append('file', blob, fileName);
  const up = await api.upload(fd);
  return {
    mediaUrl: up.url,
    fileName: up.fileName || fileName,
    fileSize: up.size || blob.size,
    durationMs: 0
  };
}

/** 语音录制器：基于 MediaRecorder，webm/mp4，松手停止 */
export class VoiceRecorder {
  constructor() { this.recorder = null; this.chunks = []; this.stream = null; this.startAt = 0; }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('当前浏览器不支持录音');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.chunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4'
               : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    this.recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.recorder.ondataavailable = e => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.startAt = Date.now();
    this.recorder.start();
  }

  /** 停止并返回 {blob, durationMs, ext} */
  stop() {
    return new Promise(resolve => {
      if (!this.recorder) { resolve(null); return; }
      this.recorder.onstop = () => {
        const mime = this.recorder.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type: mime });
        const durationMs = Date.now() - this.startAt;
        if (this.stream) this.stream.getTracks().forEach(t => t.stop());
        this.stream = null; this.recorder = null;
        resolve({ blob, durationMs, ext: mime.includes('mp4') ? 'm4a' : 'webm' });
      };
      this.recorder.stop();
    });
  }

  cancel() {
    try { if (this.recorder) this.recorder.stop(); } catch (e) {}
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null; this.recorder = null; this.chunks = [];
  }
}

/** 内存媒体查看器：点击后全屏展示图片/视频/播放语音，不落盘 */
export function openMediaViewer(mediaVO, api) {
  const type = (mediaVO.type || '').toUpperCase();
  const url = api.fileUrl(mediaVO.name || mediaVO.mediaUrl);
  const mask = document.createElement('div');
  Object.assign(mask.style, {
    position: 'fixed', inset: '0', background: 'rgba(0,0,0,.92)', zIndex: '300',
    display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column'
  });
  let el;
  if (type === 'VIDEO') {
    el = document.createElement('video');
    el.src = url; el.controls = true; el.autoplay = true;
    el.style.maxWidth = '100%'; el.style.maxHeight = '80%';
  } else if (type === 'VOICE') {
    el = document.createElement('audio');
    el.src = url; el.controls = true; el.autoplay = true;
  } else {
    el = document.createElement('img');
    el.src = url; el.style.maxWidth = '100%'; el.style.maxHeight = '80%'; el.style.objectFit = 'contain';
  }
  const close = document.createElement('div');
  close.textContent = '关闭';
  Object.assign(close.style, { color: '#fff', marginTop: '20px', fontSize: '15px', padding: '8px 16px', border: '1px solid #fff', borderRadius: '20px' });
  close.onclick = () => mask.remove();
  mask.appendChild(el); mask.appendChild(close);
  mask.onclick = e => { if (e.target === mask) mask.remove(); };
  document.body.appendChild(mask);
}
