import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  Loader2,
  QrCode,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { parseCardQrPayload } from '../lib/battleCardArtwork.ts';

interface QrCardScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDecoded: (result: { serial: string; code: string; autoRedeem: boolean }) => void;
  defaultAutoRedeem?: boolean;
}

function decodeImageWithJsQr(img: HTMLImageElement): string | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return null;

  const tryRegion = (sx: number, sy: number, sw: number, sh: number, targetScale = 1): string | null => {
    const outW = Math.max(120, Math.min(1800, Math.round(sw * targetScale)));
    const outH = Math.max(120, Math.min(1800, Math.round(sh * targetScale)));
    canvas.width = outW;
    canvas.height = outH;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    const data = ctx.getImageData(0, 0, outW, outH);
    const code = jsQR(data.data, data.width, data.height, {
      inversionAttempts: 'attemptBoth',
    });
    return code?.data || null;
  };

  // Pass 1: Bottom-right quadrant (where Battle Ultra Sea card QR frame lives) upscaled for crisp detection
  const brResult = tryRegion(Math.floor(w * 0.72), Math.floor(h * 0.56), Math.ceil(w * 0.28), Math.ceil(h * 0.44), 2);
  if (brResult) return brResult;

  // Pass 2: Tighter corner crop matching exact card template QR area
  const exactResult = tryRegion(Math.floor(w * 0.80), Math.floor(h * 0.66), Math.ceil(w * 0.19), Math.ceil(h * 0.32), 2.5);
  if (exactResult) return exactResult;

  // Pass 3: Full image scan (works for standalone QR images or cropped screenshots)
  const fullScale = w > 1200 ? 1200 / w : 1;
  return tryRegion(0, 0, w, h, fullScale);
}

export function QrCardScannerModal({
  open,
  onClose,
  onDecoded,
  defaultAutoRedeem = true,
}: QrCardScannerModalProps) {
  const [mode, setMode] = useState<'camera' | 'upload'>('camera');
  const [autoRedeem, setAutoRedeem] = useState(defaultAutoRedeem);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanningFile, setScanningFile] = useState(false);
  const [matchedPreview, setMatchedPreview] = useState<{ serial: string; code: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const handledRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const handleSuccess = useCallback(
    (parsed: { serial: string; code: string }) => {
      if (handledRef.current) return;
      handledRef.current = true;
      stopCamera();
      setScanError(null);
      setMatchedPreview(parsed);
      window.setTimeout(() => {
        onDecoded({ serial: parsed.serial, code: parsed.code, autoRedeem });
        onClose();
      }, 450);
    },
    [autoRedeem, onClose, onDecoded, stopCamera]
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      setScanError(null);
      setCameraError(null);
      setMatchedPreview(null);
      handledRef.current = false;
      return;
    }
    handledRef.current = false;
    setMatchedPreview(null);
    setScanError(null);
    setAutoRedeem(defaultAutoRedeem);
  }, [open, defaultAutoRedeem, stopCamera]);

  useEffect(() => {
    if (!open || mode !== 'camera' || handledRef.current) {
      stopCamera();
      return;
    }

    let cancelled = false;
    const startCamera = async () => {
      setCameraError(null);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Trình duyệt hoặc thiết bị này không hỗ trợ Camera. Vui lòng chuyển sang mục "Tải ảnh thẻ lên" để quét QR.'
        );
        setMode('upload');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);

        const tick = () => {
          if (cancelled || handledRef.current) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState >= 2) {
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            if (vw > 0 && vh > 0) {
              const targetW = Math.min(vw, 900);
              const scale = targetW / vw;
              canvas.width = targetW;
              canvas.height = Math.round(vh * scale);
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const result = jsQR(imgData.data, imgData.width, imgData.height, {
                  inversionAttempts: 'attemptBoth',
                });
                if (result?.data) {
                  const parsed = parseCardQrPayload(result.data);
                  if (parsed) {
                    handleSuccess(parsed);
                    return;
                  }
                }
              }
            }
          }
          rafRef.current = window.requestAnimationFrame(tick);
        };
        rafRef.current = window.requestAnimationFrame(tick);
      } catch {
        if (!cancelled) {
          setCameraError(
            'Không thể mở Camera (chưa cấp quyền hoặc bị chặn). Bạn hãy tải ảnh thẻ Battle Ultra Sea lên ở tab bên cạnh để quét tự động.'
          );
          setCameraActive(false);
        }
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, mode, handleSuccess, stopCamera]);

  const decodeFile = useCallback(
    async (file: File) => {
      if (!file) return;
      setScanningFile(true);
      setScanError(null);
      try {
        const objectUrl = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Không thể đọc file ảnh này.'));
            el.src = objectUrl;
          });
          const raw = decodeImageWithJsQr(img);
          if (!raw) {
            setScanError(
              'Không phát hiện được mã QR trong ảnh. Hãy đảm bảo ảnh rõ nét và còn nguyên khung QR ở góc dưới bên phải.'
            );
            return;
          }
          const parsed = parseCardQrPayload(raw);
          if (!parsed) {
            setScanError(
              'Mã QR quét được không phải thẻ Battle Ultra Sea hợp lệ (cần chứa đúng 14 ký tự Seri và 12 ký tự Mã Thẻ).'
            );
            return;
          }
          handleSuccess(parsed);
        } finally {
          URL.revokeObjectURL(objectUrl);
        }
      } catch (err) {
        setScanError(err instanceof Error ? err.message : 'Lỗi đọc ảnh thẻ.');
      } finally {
        setScanningFile(false);
      }
    },
    [handleSuccess]
  );

  // Support Ctrl+V pasting a card screenshot directly while modal is open
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            setMode('upload');
            void decodeFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, decodeFile]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Quét mã QR thẻ Battle Ultra Sea"
    >
      <div className="w-full max-w-md rounded-2xl border border-cyan-400/50 bg-[#0b192d] p-5 shadow-2xl space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-700/70 pb-3">
          <div className="flex items-center gap-2 text-sm sm:text-base font-extrabold text-white">
            <QrCode className="h-5 w-5 text-cyan-400 shrink-0" />
            <span>Quét QR Thẻ Battle Ultra Sea</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ quét QR"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-[#071222] text-slate-300 hover:border-red-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-[#071222] p-1">
          <button
            type="button"
            onClick={() => {
              setScanError(null);
              setMode('camera');
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-colors cursor-pointer ${
              mode === 'camera'
                ? 'bg-cyan-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Quét Camera</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setScanError(null);
              setMode('upload');
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-colors cursor-pointer ${
              mode === 'upload'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Tải ảnh thẻ lên</span>
          </button>
        </div>

        {/* Scanner Body */}
        {matchedPreview ? (
          <div className="rounded-xl border border-emerald-400/60 bg-emerald-950/40 p-6 text-center space-y-2">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" />
            <div className="text-sm font-extrabold text-white">Đã quét đúng thẻ Battle Ultra Sea!</div>
            <div className="font-mono text-xs text-emerald-200">
              Seri: {matchedPreview.serial} · Mã: {matchedPreview.code}
            </div>
            <p className="text-[11px] text-emerald-300">
              {autoRedeem ? 'Đang tự động nhận diện mệnh giá và nạp ngay...' : 'Đang tự điền vào biểu mẫu nạp thẻ...'}
            </p>
          </div>
        ) : mode === 'camera' ? (
          <div className="space-y-3">
            <div className="relative aspect-square w-full overflow-hidden rounded-xl border border-cyan-500/40 bg-[#050c18]">
              <video
                ref={videoRef}
                playsInline
                muted
                className="h-full w-full object-cover"
              />
              <canvas ref={canvasRef} className="hidden" />
              {cameraActive && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="h-48 w-48 rounded-2xl border-2 border-cyan-300/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]" />
                </div>
              )}
              {!cameraActive && !cameraError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300">
                  <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
                  <span>Đang mở Camera quét mã QR...</span>
                </div>
              )}
              {cameraError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-xs text-amber-200 bg-[#071222]/95">
                  <Camera className="h-8 w-8 text-amber-400" />
                  <p className="leading-relaxed">{cameraError}</p>
                  <button
                    type="button"
                    onClick={() => setMode('upload')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Chọn ảnh thẻ ngay</span>
                  </button>
                </div>
              )}
            </div>
            <p className="text-center text-[11px] text-slate-400">
              Hướng Camera vào ô vuông QR ở góc dưới bên phải ảnh thẻ Battle Ultra Sea.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void decodeFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={scanningFile}
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed border-amber-400/50 bg-[#071222] px-4 py-10 text-center transition-colors hover:border-amber-400 hover:bg-[#0d1e36] cursor-pointer disabled:opacity-50"
            >
              {scanningFile ? (
                <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
              ) : (
                <Upload className="h-8 w-8 text-amber-400" />
              )}
              <div className="text-xs sm:text-sm font-bold text-white">
                {scanningFile ? 'Đang quét mã QR trên ảnh thẻ...' : 'Nhấn để chọn ảnh thẻ Battle Ultra Sea'}
              </div>
              <p className="text-[11px] text-slate-400">
                Hỗ trợ PNG/JPG tải từ web, ảnh chụp Gmail, hoặc nhấn Ctrl+V để dán ảnh trực tiếp
              </p>
            </button>
          </div>
        )}

        {scanError && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/50 bg-red-950/35 px-3 py-2.5 text-xs text-red-200">
            <XCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <span>{scanError}</span>
          </div>
        )}

        {/* Auto-redeem Toggle */}
        <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-700/80 bg-[#071222] px-3.5 py-2.5 text-xs cursor-pointer">
          <span className="font-semibold text-slate-200">
            Tự động nạp ngay khi quét đúng mã QR (tự nhận mệnh giá)
          </span>
          <input
            type="checkbox"
            checked={autoRedeem}
            onChange={(e) => setAutoRedeem(e.target.checked)}
            className="h-4 w-4 accent-emerald-500 cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
}
