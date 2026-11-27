import React, { useEffect, useState } from 'react';
import {
  Loader2,
  RotateCcw,
  RotateCw,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import { Captcha3DViewport } from './Captcha3DViewport.tsx';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

interface RotateChallenge {
  step: 1 | 2;
  totalSteps: number;
  shapeId: string;
  targetAngle: number;
  startAngle: number;
  challengeToken: string;
}

interface HumanVerifyModalProps {
  open: boolean;
  onClose: () => void;
  onVerified: (humanToken: string) => void | Promise<void>;
}

const LOCAL_SHAPES = ['ship', 'anchor', 'sword', 'key'] as const;
const LOCAL_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const;

function createLocalStep(step: 1 | 2, excludeShape?: string): RotateChallenge {
  const pool = excludeShape
    ? LOCAL_SHAPES.filter((s) => s !== excludeShape)
    : [...LOCAL_SHAPES];
  const shapeId = pool[Math.floor(Math.random() * pool.length)];
  const targetAngle = LOCAL_ANGLES[Math.floor(Math.random() * LOCAL_ANGLES.length)];
  const startChoices = LOCAL_ANGLES.filter((a) => a !== targetAngle);
  const startAngle = startChoices[Math.floor(Math.random() * startChoices.length)];
  return {
    step,
    totalSteps: 2,
    shapeId,
    targetAngle,
    startAngle,
    challengeToken: `local-step-${step}`,
  };
}


export function HumanVerifyModal({
  open,
  onClose,
  onVerified,
}: HumanVerifyModalProps) {
  const [challenge, setChallenge] = useState<RotateChallenge | null>(null);
  const [displayAngle, setDisplayAngle] = useState(0);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localFallback, setLocalFallback] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFirstStep = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      let res = await apiFetch('/api/auth/captcha/challenge');
      if (!res.ok) {
        await new Promise((r) => setTimeout(r, 400));
        res = await apiFetch('/api/auth/captcha/challenge');
      }
      if (!res.ok) {
        throw new Error('BACKEND_UNAVAILABLE');
      }
      const data = await readJsonSafe<RotateChallenge & { error?: string }>(res);
      if (!data.challengeToken) {
        throw new Error('BACKEND_UNAVAILABLE');
      }
      setLocalFallback(false);
      setChallenge(data);
      setDisplayAngle(data.startAngle);
    } catch {
      // Fallback for static exports / standalone pages without a backend server
      setLocalFallback(true);
      const localChallenge = createLocalStep(1);
      setChallenge(localChallenge);
      setDisplayAngle(localChallenge.startAngle);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setChallenge(null);
      setErrorMsg(null);
      setLocalFallback(false);
      void loadFirstStep();
    }
  }, [open]);

  if (!open) return null;

  const handleRotate = (delta: number) => {
    if (loading || submitting) return;
    setErrorMsg(null);
    setDisplayAngle((prev) => prev + delta);
  };

  const handleConfirmStep = async () => {
    if (!challenge || loading || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const normalized = ((displayAngle % 360) + 360) % 360;

    if (localFallback) {
      try {
        if (normalized !== challenge.targetAngle) {
          setErrorMsg('Hướng ảnh bên phải chưa giống bên trái. Vui lòng thử lại.');
          const resetStep = createLocalStep(1);
          setChallenge(resetStep);
          setDisplayAngle(resetStep.startAngle);
          return;
        }
        if (challenge.step === 1) {
          const step2 = createLocalStep(2, challenge.shapeId);
          setChallenge(step2);
          setDisplayAngle(step2.startAngle);
          return;
        }
        await onVerified('local-human-verified');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      const res = await apiFetch('/api/auth/captcha/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken: challenge.challengeToken,
          angle: normalized,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        stepComplete?: number;
        nextChallenge?: RotateChallenge;
        humanToken?: string;
        error?: string;
      }>(res);

      if (!res.ok) {
        setErrorMsg(data.error || 'Hướng ảnh bên phải chưa giống bên trái. Vui lòng thử lại.');
        await loadFirstStep();
        return;
      }

      if (data.stepComplete === 1 && data.nextChallenge) {
        setChallenge(data.nextChallenge);
        setDisplayAngle(data.nextChallenge.startAngle);
        return;
      }

      if (data.humanToken) {
        await onVerified(data.humanToken);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi xác minh.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tôi không phải người máy"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4"
    >
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-amber-400/50 bg-[#0d1e36] p-4 sm:p-6 shadow-2xl">
        {/* Header */}
        <div className="mb-3 flex items-center justify-between gap-3 border-b border-slate-700/70 pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-amber-400 shrink-0" />
            <h2 className="font-display text-base font-bold text-white">
              Tôi không phải người máy
            </h2>
          </div>
          {challenge && (
            <span className="font-mono text-xs font-bold text-cyan-300 tabular-nums">
              Bước {challenge.step} / {challenge.totalSteps}
            </span>
          )}
        </div>

        <p className="mb-4 text-xs leading-relaxed text-slate-300">
          Xoay ảnh <strong className="text-amber-300">bên phải</strong> giống <strong className="text-cyan-300">bên trái</strong>.
        </p>

        {errorMsg && (
          <div className="mb-4 rounded-xl border border-red-500/50 bg-red-950/60 px-3.5 py-2.5 text-xs text-red-200">
            {errorMsg}
          </div>
        )}

        {loading || !challenge ? (
          <div className="flex h-52 flex-col items-center justify-center gap-2 text-slate-400">
            <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
            <span className="text-xs">Đang khởi tạo mô hình 3D...</span>
          </div>
        ) : (
          <div>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-4">
              {/* Left: Target Reference 3D Orientation */}
              <div className="flex items-center justify-center rounded-xl border border-cyan-400/35 bg-[#071222] p-2 sm:p-3">
                <div className="relative h-28 w-28 min-[390px]:h-36 min-[390px]:w-36 sm:h-44 sm:w-44 overflow-hidden rounded-full border-2 border-cyan-400/40 bg-[#06101f] shadow-[0_0_24px_rgba(34,211,238,0.16)]">
                  <Captcha3DViewport
                    shapeId={challenge.shapeId}
                    angleDeg={challenge.targetAngle}
                    accent="cyan"
                  />
                </div>
              </div>

              {/* Right: User Rotatable 3D Orientation */}
              <div className="flex items-center justify-center rounded-xl border border-amber-400/45 bg-[#071222] p-2 sm:p-3">
                <div className="relative h-28 w-28 min-[390px]:h-36 min-[390px]:w-36 sm:h-44 sm:w-44 overflow-hidden rounded-full border-2 border-amber-400/50 bg-[#06101f] shadow-[0_0_24px_rgba(251,191,36,0.18)]">
                  <Captcha3DViewport
                    shapeId={challenge.shapeId}
                    angleDeg={displayAngle}
                    accent="amber"
                    onStepRotate={handleRotate}
                  />
                </div>
              </div>
            </div>

            {/* Rotate Left / Right Buttons */}
            <div className="mt-3.5 grid grid-cols-2 sm:flex sm:items-center sm:justify-center gap-2.5 sm:gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRotate(-45)}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-600 bg-[#071222] px-4 py-2.5 text-xs font-bold text-slate-100 transition-colors hover:border-cyan-400/70 hover:text-cyan-200 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4 shrink-0" />
                <span>Xoay trái</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleRotate(45)}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-600 bg-[#071222] px-4 py-2.5 text-xs font-bold text-slate-100 transition-colors hover:border-amber-400/70 hover:text-amber-200 cursor-pointer disabled:opacity-50"
              >
                <span>Xoay phải</span>
                <RotateCw className="h-4 w-4 shrink-0" />
              </button>
            </div>

            {/* Modal Footer: Decline / Confirm */}
            <div className="mt-5 grid grid-cols-2 sm:flex sm:items-center sm:justify-between gap-3 border-t border-slate-700/60 pt-4">
              <DeclineButton
                label="Từ Chối"
                onClick={onClose}
                disabled={submitting}
                className="w-full sm:w-auto min-h-[44px] px-4 sm:px-5 py-2.5 text-xs"
              />
              <ConfirmButton
                label={challenge.step === 1 ? 'Tiếp Theo' : 'Xác Nhận'}
                state={submitting ? 'loading' : 'idle'}
                onClick={handleConfirmStep}
                className="w-full sm:w-auto min-h-[44px] px-4 sm:px-6 py-2.5 text-xs"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
