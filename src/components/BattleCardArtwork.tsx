import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, Loader2 } from 'lucide-react';
import {
  buildCardQrPayload,
  CARD_LAYOUT,
  CARD_TEMPLATE_HEIGHT,
  CARD_TEMPLATE_URL,
  CARD_TEMPLATE_WIDTH,
  formatCardDisplaySpacing,
} from '../lib/battleCardArtwork.ts';

interface BattleCardArtworkProps {
  serial: string;
  code: string;
  amount: number;
  orderCode?: string;
  isTestCard?: boolean;
  compact?: boolean;
  showDownload?: boolean;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không thể tải ảnh thẻ mẫu.'));
    img.src = src;
  });
}

export async function renderBattleCardPngDataUrl(
  serial: string,
  code: string
): Promise<string> {
  const cleanSerial = formatCardDisplaySpacing(serial);
  const cleanCode = formatCardDisplaySpacing(code);
  const qrPayload = buildCardQrPayload(cleanSerial, cleanCode);

  const [bgImg, qrDataUrl] = await Promise.all([
    loadImage(CARD_TEMPLATE_URL),
    QRCode.toDataURL(qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: CARD_LAYOUT.qr.size * 2,
      color: {
        dark: '#020617',
        light: '#ffffff',
      },
    }),
  ]);
  const qrImg = await loadImage(qrDataUrl);

  const canvas = document.createElement('canvas');
  canvas.width = CARD_TEMPLATE_WIDTH;
  canvas.height = CARD_TEMPLATE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Trình duyệt không hỗ trợ tạo ảnh thẻ.');
  }

  ctx.drawImage(bgImg, 0, 0, CARD_TEMPLATE_WIDTH, CARD_TEMPLATE_HEIGHT);

  // SERI text (centered inside dark SERI bar)
  ctx.save();
  ctx.font = '900 52px "JetBrains Mono", "Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#020617';
  ctx.fillStyle = '#fef08a';
  const serialCenterX = CARD_LAYOUT.serial.x + CARD_LAYOUT.serial.w / 2;
  ctx.strokeText(cleanSerial, serialCenterX, CARD_LAYOUT.serial.midY + 2, CARD_LAYOUT.serial.w - 30);
  ctx.fillText(cleanSerial, serialCenterX, CARD_LAYOUT.serial.midY + 2, CARD_LAYOUT.serial.w - 30);
  ctx.restore();

  // MÃ THẺ text (centered inside dark MÃ THẺ bar)
  ctx.save();
  ctx.font = '900 56px "JetBrains Mono", "Courier New", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#020617';
  ctx.fillStyle = '#a5f3fc';
  const codeCenterX = CARD_LAYOUT.code.x + CARD_LAYOUT.code.w / 2;
  ctx.strokeText(cleanCode, codeCenterX, CARD_LAYOUT.code.midY + 2, CARD_LAYOUT.code.w - 30);
  ctx.fillText(cleanCode, codeCenterX, CARD_LAYOUT.code.midY + 2, CARD_LAYOUT.code.w - 30);
  ctx.restore();

  // White rounded QR frame box + real QR code inside bottom-right viewfinder
  const { x, y, size } = CARD_LAYOUT.qr;
  const r = 14;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + size - r, y);
  ctx.quadraticCurveTo(x + size, y, x + size, y + r);
  ctx.lineTo(x + size, y + size - r);
  ctx.quadraticCurveTo(x + size, y + size, x + size - r, y + size);
  ctx.lineTo(x + r, y + size);
  ctx.quadraticCurveTo(x, y + size, x, y + size - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
  ctx.drawImage(qrImg, x + 4, y + 4, size - 8, size - 8);
  ctx.restore();

  return canvas.toDataURL('image/png');
}

export function BattleCardArtwork({
  serial,
  code,
  amount,
  orderCode,
  isTestCard = false,
  compact = false,
  showDownload = true,
}: BattleCardArtworkProps) {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [downloading, setDownloading] = useState(false);

  const cleanSerial = formatCardDisplaySpacing(serial);
  const cleanCode = formatCardDisplaySpacing(code);

  useEffect(() => {
    if (!cleanSerial || !cleanCode) return;
    let active = true;
    const payload = buildCardQrPayload(cleanSerial, cleanCode);
    QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 360,
      color: {
        dark: '#020617',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {
        if (active) setQrUrl('');
      });
    return () => {
      active = false;
    };
  }, [cleanSerial, cleanCode]);

  const handleDownloadPng = async () => {
    if (downloading || !cleanSerial || !cleanCode) return;
    setDownloading(true);
    try {
      const dataUrl = await renderBattleCardPngDataUrl(cleanSerial, cleanCode);
      const a = document.createElement('a');
      a.href = dataUrl;
      const tag = orderCode || cleanSerial.slice(0, 8);
      a.download = `BattleUltraSea-${tag}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      // Ignore transient download issue
    } finally {
      setDownloading(false);
    }
  };

  if (!cleanSerial || !cleanCode) return null;

  const pct = (val: number, total: number) => `${(val / total) * 100}%`;

  return (
    <div className="space-y-2">
      <div className="relative w-full overflow-hidden rounded-xl border border-amber-400/50 bg-[#050c18] shadow-xl aspect-[1670/942] select-none">
        <img
          src={CARD_TEMPLATE_URL}
          alt="Thẻ Battle Ultra Sea"
          className="h-full w-full object-cover"
          draggable={false}
        />

        {/* Amount / Order subtle tag top-right */}
        <div
          className="absolute right-[2.2%] top-[3%] rounded-lg border border-amber-400/70 bg-[#050c18]/85 px-2 py-0.5 text-right backdrop-blur-xs"
        >
          <span
            className="block font-mono font-black leading-tight text-amber-300"
            style={{ fontSize: compact ? 'clamp(9px, 2vw, 13px)' : 'clamp(11px, 2.2vw, 18px)' }}
          >
            {isTestCard || amount === 0 ? 'TEST 0đ' : `${Number(amount).toLocaleString('vi-VN')}đ`}
          </span>
        </div>

        {/* Exact SERI overlay inside the SERI dark bar */}
        <div
          className="absolute flex items-center justify-center overflow-hidden"
          style={{
            left: pct(CARD_LAYOUT.serial.x, CARD_TEMPLATE_WIDTH),
            top: pct(CARD_LAYOUT.serial.y, CARD_TEMPLATE_HEIGHT),
            width: pct(CARD_LAYOUT.serial.w, CARD_TEMPLATE_WIDTH),
            height: pct(CARD_LAYOUT.serial.h, CARD_TEMPLATE_HEIGHT),
          }}
        >
          <span
            className="font-mono font-extrabold tracking-[0.06em] text-amber-200 whitespace-nowrap leading-none drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]"
            style={{
              fontSize: compact ? 'clamp(9px, 2.2vw, 16px)' : 'clamp(11px, 2.65vw, 22px)',
            }}
          >
            {cleanSerial}
          </span>
        </div>

        {/* Exact MÃ THẺ overlay inside the MÃ THẺ dark bar */}
        <div
          className="absolute flex items-center justify-center overflow-hidden"
          style={{
            left: pct(CARD_LAYOUT.code.x, CARD_TEMPLATE_WIDTH),
            top: pct(CARD_LAYOUT.code.y, CARD_TEMPLATE_HEIGHT),
            width: pct(CARD_LAYOUT.code.w, CARD_TEMPLATE_WIDTH),
            height: pct(CARD_LAYOUT.code.h, CARD_TEMPLATE_HEIGHT),
          }}
        >
          <span
            className="font-mono font-black tracking-[0.08em] text-sky-300 whitespace-nowrap leading-none drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]"
            style={{
              fontSize: compact ? 'clamp(9px, 2.35vw, 17px)' : 'clamp(12px, 2.85vw, 24px)',
            }}
          >
            {cleanCode}
          </span>
        </div>

        {/* Real QR Code inside bottom-right viewfinder box */}
        {qrUrl && (
          <div
            className="absolute overflow-hidden rounded-[6%] bg-white p-[0.25%] shadow-lg"
            style={{
              left: pct(CARD_LAYOUT.qr.x, CARD_TEMPLATE_WIDTH),
              top: pct(CARD_LAYOUT.qr.y, CARD_TEMPLATE_HEIGHT),
              width: pct(CARD_LAYOUT.qr.size, CARD_TEMPLATE_WIDTH),
              height: pct(CARD_LAYOUT.qr.size, CARD_TEMPLATE_HEIGHT),
            }}
          >
            <img
              src={qrUrl}
              alt="Mã QR thẻ Battle Ultra Sea"
              className="h-full w-full object-contain"
              draggable={false}
            />
          </div>
        )}
      </div>

      {showDownload && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>Quét mã QR ở góc phải dưới của ảnh để tự điền &amp; tự nạp ngay trên web.</span>
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownloadPng()}
            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/15 px-3 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer shrink-0"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>{downloading ? 'Đang xuất ảnh...' : 'Tải Ảnh Thẻ (PNG)'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
