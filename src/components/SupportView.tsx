import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Anchor,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Clock,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiFetch, readJsonSafe } from '../lib/http.ts';
import {
  BATTLE_CARD_DENOMINATIONS,
  BATTLE_CARD_WARNING,
  type AuthUser,
  type CardSupportDraft,
  type SupportConfig,
} from '../types.ts';
import { CardSupportAiView } from './CardSupportAiView.tsx';
import { HumanVerifyModal } from './HumanVerifyBox.tsx';
import { SupportChatRatingBar } from './SupportChatRatingBar.tsx';
import { ConfirmButton, DeclineButton } from './TactileButtons.tsx';

export interface SupportSubmitPayload {
  displayName: string;
  robloxId: string;
  senderEmail: string;
  confirmSenderEmail: string;
  supportType: string;
  loginAccountType?: 'gmail' | 'roblox';
  loginAccountIdentifier?: string;
  loginIssueType?: 'Quên mật khẩu' | 'Tài khoản bị hack';
  description: string;
  otp?: string;
  otpToken?: string;
}

interface SupportViewProps {
  isAdmin: boolean;
  currentUser?: AuthUser | null;
  authToken: string;
  userEmail?: string | null;
  userRobloxName?: string | null;
  supportConfig: SupportConfig;
  onUpdateSupportConfig: (next: {
    recipientEmail?: string;
    additionalRecipientEmails?: string[];
    categories?: string[];
  }) => Promise<void>;
  onSubmitSupport: (payload: SupportSubmitPayload) => Promise<{
    ok: boolean;
    ticketCode: string;
    emailDispatched: boolean;
  }>;
  onRefreshState: () => Promise<void>;
  onReturnToAnnouncement?: () => void;
  initialCardSupportDraft?: CardSupportDraft | null;
  onClearCardSupportDraft?: () => void;
}

export function SupportView({
  isAdmin,
  currentUser = null,
  authToken,
  userEmail,
  userRobloxName,
  supportConfig,
  onUpdateSupportConfig,
  onSubmitSupport,
  onRefreshState,
  onReturnToAnnouncement,
  initialCardSupportDraft = null,
  onClearCardSupportDraft,
}: SupportViewProps) {
  const isStrictOwner =
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport@gmail.com' ||
    currentUser?.identifier?.toLowerCase() === 'battleultraseasupport' ||
    currentUser?.identifier?.toLowerCase() === 'hieuchoyyyyy';
  const isOwner = isAdmin || isStrictOwner;

  const [logoError, setLogoError] = useState(false);

  // Support form inputs
  const [displayName, setDisplayName] = useState(userRobloxName || '');
  const [robloxId, setRobloxId] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [confirmSenderEmail, setConfirmSenderEmail] = useState('');
  const [supportType, setSupportType] = useState('');
  const [loginAccountType, setLoginAccountType] = useState<'gmail' | 'roblox' | ''>('');
  const [loginAccountIdentifier, setLoginAccountIdentifier] = useState('');
  const [loginIssueType, setLoginIssueType] = useState<'Quên mật khẩu' | 'Tài khoản bị hack' | ''>('');
  const [description, setDescription] = useState('');

  // Card recharge error support ("Lỗi nạp thẻ") states
  const [cardErrorAmount, setCardErrorAmount] = useState<number>(50000);
  const [cardErrorSerial, setCardErrorSerial] = useState('');
  const [cardErrorCode, setCardErrorCode] = useState('');
  const [showCardErrorCode, setShowCardErrorCode] = useState(true);
  const [cardErrorOrderCode, setCardErrorOrderCode] = useState('');
  const [cardErrorIssueType, setCardErrorIssueType] = useState('Nạp báo lỗi / không nhận');
  const [dedicatedAiCardView, setDedicatedAiCardView] = useState(false);

  useEffect(() => {
    if (!initialCardSupportDraft) return;
    setDedicatedAiView(false);
    setDedicatedAiCardView(false);
    setSupportType('Lỗi nạp thẻ');
    if (typeof initialCardSupportDraft.amount === 'number') {
      setCardErrorAmount(initialCardSupportDraft.amount);
    }
    if (typeof initialCardSupportDraft.serial === 'string') {
      setCardErrorSerial(
        initialCardSupportDraft.serial.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14)
      );
    }
    if (typeof initialCardSupportDraft.code === 'string') {
      setCardErrorCode(
        initialCardSupportDraft.code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)
      );
    }
    if (typeof initialCardSupportDraft.orderCode === 'string') {
      setCardErrorOrderCode(initialCardSupportDraft.orderCode.toUpperCase().trim());
    }
    if (initialCardSupportDraft.issueCategory) {
      setCardErrorIssueType(initialCardSupportDraft.issueCategory);
    }
    if (initialCardSupportDraft.description) {
      setDescription(initialCardSupportDraft.description);
    }
    if (userEmail) {
      setSenderEmail((prev) => prev || userEmail);
      setConfirmSenderEmail((prev) => prev || userEmail);
    }
    setErrorMsg(null);
    onClearCardSupportDraft?.();
    window.setTimeout(() => {
      document.getElementById('support-card-issue-type')?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }, 100);
  }, [initialCardSupportDraft, onClearCardSupportDraft, userEmail]);

  // Captcha + OTP steps for all support categories
  const [humanVerifyOpen, setHumanVerifyOpen] = useState(false);
  const [otpStep, setOtpStep] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpToken, setOtpToken] = useState('');
  const [otpMockCode, setOtpMockCode] = useState<string | null>(null);
  const [otpEmailSent, setOtpEmailSent] = useState(true);
  const [otpSending, setOtpSending] = useState(false);
  const verifyingOtpRef = useRef(false);
  const otpInputRef = useRef<HTMLInputElement | null>(null);

  // Interactive AI Support Recovery Chat (for "Không thể đăng nhập" -> Quên mật khẩu / Tài khoản bị hack)
  interface AiChatMessage {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    isFinalOfficialNotice?: boolean;
  }
  const createInitialAiMessages = (): AiChatMessage[] => [
    {
      id: 'ai-welcome',
      role: 'assistant',
      text: 'Xin chào! Mình là Trợ Lý AI Hỗ Trợ Khôi Phục Tài Khoản BATTLE ULTRA SEA. Nếu bạn gặp sự cố Không thể đăng nhập, Quên mật khẩu hoặc Tài khoản bị hack, hãy chọn loại tài khoản ở trên hoặc nhắn cho mình biết tên tài khoản bị mất và Gmail để bắt đầu xác thực OTP nhé.',
    },
  ];
  const [aiMessages, setAiMessages] = useState<AiChatMessage[]>(createInitialAiMessages);
  const [aiInput, setAiInput] = useState('');
  const [aiSending, setAiSending] = useState(false);
  const [aiReadyForOtp, setAiReadyForOtp] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [dedicatedAiView, setDedicatedAiView] = useState(false);
  const [aiOtpGmail, setAiOtpGmail] = useState('');
  const [aiOtpSending, setAiOtpSending] = useState(false);
  const [aiOtpToken, setAiOtpToken] = useState('');
  const [aiOtpCode, setAiOtpCode] = useState('');
  const [aiOtpEmailSent, setAiOtpEmailSent] = useState(true);
  const [aiOtpSmtpConfigured, setAiOtpSmtpConfigured] = useState(true);
  const [aiOtpMockCode, setAiOtpMockCode] = useState<string | null>(null);
  const [aiOtpVerifying, setAiOtpVerifying] = useState(false);
  const [aiScheduledResult, setAiScheduledResult] = useState<{
    targetIdentifier: string;
    targetAuthType: 'gmail' | 'roblox';
    verifiedGmail: string;
    sendAt: string;
  } | null>(null);
  const [aiTicketResult, setAiTicketResult] = useState<{
    ticketCode: string;
    verifiedGmail: string;
    ratingToken: string;
    emailDispatched: boolean;
    smtpConfigured: boolean;
  } | null>(null);
  const aiChatEndRef = useRef<HTMLDivElement | null>(null);
  const aiOtpVerifyingRef = useRef(false);

  useEffect(() => {
    if (loginAccountType === 'gmail' && loginAccountIdentifier.trim()) {
      setAiOtpGmail(loginAccountIdentifier.trim());
    }
  }, [loginAccountType, loginAccountIdentifier]);

  useEffect(() => {
    if (!aiOtpGmail && senderEmail.trim()) {
      setAiOtpGmail(senderEmail.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [senderEmail]);

  useEffect(() => {
    const checkHashForLoginAi = () => {
      if (typeof window === 'undefined') return;
      const hash = window.location.hash || '';
      if (hash.startsWith('#/support') && hash.includes('ai=login')) {
        setSupportType('Không thể đăng nhập');
        setErrorMsg(null);
        const rawDesc = description.trim();
        window.history.replaceState(null, '', '#/support');
        void startDedicatedAiRecovery(rawDesc);
      }
    };
    checkHashForLoginAi();
    window.addEventListener('hashchange', checkHashForLoginAi);
    return () => window.removeEventListener('hashchange', checkHashForLoginAi);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (supportType === 'Không thể đăng nhập' || dedicatedAiView) {
      aiChatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [aiMessages, supportType, dedicatedAiView, aiOtpToken, aiScheduledResult, aiTicketResult]);

  const displayCategories = useMemo(() => {
    const raw = [...(supportConfig.categories || [])];
    const ensureCategory = (name: string) => {
      if (!raw.includes(name)) {
        const khacIdx = raw.findIndex((c) => c.trim().toLowerCase() === 'khác');
        if (khacIdx >= 0) {
          raw.splice(khacIdx, 0, name);
        } else {
          raw.push(name);
        }
      }
    };
    ensureCategory('Lỗi nạp thẻ');
    ensureCategory('Không thể đăng nhập');
    return raw;
  }, [supportConfig.categories]);

  useEffect(() => {
    if (userRobloxName) {
      setDisplayName((prev) => prev || userRobloxName);
    }
  }, [userRobloxName]);

  // Editable recipient Gmail & additional notification Gmails
  const [editingEmail, setEditingEmail] = useState(false);
  const [draftEmail, setDraftEmail] = useState(supportConfig.recipientEmail || '');
  const [draftAdditionalEmails, setDraftAdditionalEmails] = useState<string[]>(
    supportConfig.additionalRecipientEmails || []
  );
  const [newAdditionalEmailInput, setNewAdditionalEmailInput] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Editable custom support categories
  const [editingCategories, setEditingCategories] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState('');
  const [draftCategories, setDraftCategories] = useState<string[]>(supportConfig.categories);
  const [savingCategories, setSavingCategories] = useState(false);

  // Owner SMTP diagnostic & test send
  const [smtpConfigured, setSmtpConfigured] = useState<boolean | null>(null);
  const [smtpUserMasked, setSmtpUserMasked] = useState<string | null>(null);
  const [smtpTesting, setSmtpTesting] = useState(false);
  const [smtpTestNotice, setSmtpTestNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!isStrictOwner) return;
    let active = true;
    const headers: Record<string, string> = authToken
      ? { Authorization: `Bearer ${authToken}` }
      : {};
    apiFetch('/api/owner/smtp-status', { headers })
      .then((res) =>
        res.ok ? readJsonSafe<{ configured?: boolean; smtpUserMasked?: string | null }>(res) : null
      )
      .then((data) => {
        if (!active || !data) return;
        setSmtpConfigured(Boolean(data.configured));
        setSmtpUserMasked(data.smtpUserMasked || null);
      })
      .catch(() => {
        // Ignore non-critical check error
      });
    return () => {
      active = false;
    };
  }, [isStrictOwner, authToken]);

  const handleTestSmtpEmail = async () => {
    if (!isStrictOwner || smtpTesting) return;
    setSmtpTesting(true);
    setSmtpTestNotice(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      };
      const res = await apiFetch('/api/owner/smtp-test', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          recipientEmail: supportConfig.recipientEmail || 'battleultraseasupport@gmail.com',
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        configured?: boolean;
        message?: string;
        error?: string;
      }>(res);
      if (typeof data.configured === 'boolean') {
        setSmtpConfigured(data.configured);
      }
      if (!res.ok || !data.ok) {
        setSmtpTestNotice({
          ok: false,
          text: data.error || 'Không thể gửi email OTP thử nghiệm.',
        });
        return;
      }
      setSmtpTestNotice({
        ok: true,
        text: data.message || 'Đã gửi email OTP thử nghiệm thành công.',
      });
    } catch (err) {
      setSmtpTestNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Lỗi kiểm tra gửi Gmail OTP.',
      });
    } finally {
      setSmtpTesting(false);
    }
  };

  useEffect(() => {
    if (!editingEmail) {
      setDraftEmail(supportConfig.recipientEmail || '');
      setDraftAdditionalEmails(supportConfig.additionalRecipientEmails || []);
      setNewAdditionalEmailInput('');
    }
  }, [supportConfig.recipientEmail, supportConfig.additionalRecipientEmails, editingEmail]);

  useEffect(() => {
    if (!editingCategories) {
      setDraftCategories(supportConfig.categories);
    }
  }, [supportConfig.categories, editingCategories]);

  // Submission state
  const [submitState, setSubmitState] = useState<'idle' | 'loading' | 'success'>('idle');
  const [lastIssuedTicket, setLastIssuedTicket] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const aiRedirectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      if (aiRedirectTimerRef.current !== null) {
        window.clearTimeout(aiRedirectTimerRef.current);
      }
    };
  }, []);

  const handleAddDraftAdditionalEmail = () => {
    const trimmed = newAdditionalEmailInput.trim().toLowerCase();
    if (!trimmed) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setErrorMsg('Địa chỉ Gmail nhận thông báo phụ không hợp lệ.');
      return;
    }
    const primary = draftEmail.trim().toLowerCase();
    if (trimmed === primary) {
      setErrorMsg('Gmail này đã là Gmail nhận hỗ trợ chính.');
      return;
    }
    if (!draftAdditionalEmails.some((item) => item.toLowerCase() === trimmed)) {
      setDraftAdditionalEmails((prev) => [...prev, trimmed]);
    }
    setNewAdditionalEmailInput('');
    setErrorMsg(null);
  };

  const handleSaveEmail = async () => {
    const trimmed = draftEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setErrorMsg('Địa chỉ Gmail nhận hỗ trợ không hợp lệ.');
      return;
    }
    let nextAdditional = [...draftAdditionalEmails];
    const pendingExtra = newAdditionalEmailInput.trim().toLowerCase();
    if (pendingExtra) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pendingExtra)) {
        setErrorMsg('Địa chỉ Gmail nhận thông báo phụ không hợp lệ.');
        return;
      }
      if (
        pendingExtra !== trimmed.toLowerCase() &&
        !nextAdditional.some((item) => item.toLowerCase() === pendingExtra)
      ) {
        nextAdditional.push(pendingExtra);
      }
    }
    nextAdditional = nextAdditional.filter(
      (item) => item.trim().toLowerCase() !== trimmed.toLowerCase()
    );

    setSavingEmail(true);
    setErrorMsg(null);
    try {
      await onUpdateSupportConfig({
        recipientEmail: trimmed,
        additionalRecipientEmails: nextAdditional,
      });
      setNewAdditionalEmailInput('');
      setEditingEmail(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi cập nhật Gmail.');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleAddDraftCategory = () => {
    const trimmed = newCategoryInput.trim();
    if (!trimmed) return;
    if (!draftCategories.includes(trimmed)) {
      setDraftCategories((prev) => [...prev, trimmed]);
    }
    setNewCategoryInput('');
  };

  const handleSaveCategories = async () => {
    const cleaned = draftCategories.map((c) => c.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      setErrorMsg('Cần có ít nhất 1 loại hỗ trợ.');
      return;
    }
    setSavingCategories(true);
    setErrorMsg(null);
    try {
      await onUpdateSupportConfig({ categories: cleaned });
      if (supportType && !cleaned.includes(supportType)) {
        setSupportType('');
      }
      setEditingCategories(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi lưu danh sách loại hỗ trợ.');
    } finally {
      setSavingCategories(false);
    }
  };

  const requestSupportOtp = async (humanToken?: string, resendOtpToken?: string) => {
    const cleanEmail = senderEmail.trim();
    const cleanConfirm = confirmSenderEmail.trim();
    const chosenType = supportType.trim();
    if (!chosenType) {
      setErrorMsg('Vui lòng chọn Loại hỗ trợ.');
      return;
    }
    if (chosenType === 'Không thể đăng nhập') {
      if (!loginAccountType) {
        setErrorMsg('Vui lòng chọn Loại tài khoản (Gmail hoặc Roblox).');
        return;
      }
      if (!loginAccountIdentifier.trim()) {
        setErrorMsg('Vui lòng nhập thông tin đăng nhập của tài khoản.');
        return;
      }
      if (!loginIssueType) {
        setErrorMsg('Vui lòng chọn Lý do không thể đăng nhập.');
        return;
      }
    }

    setOtpSending(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/support/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderEmail: cleanEmail,
          confirmSenderEmail: cleanConfirm,
          supportType: chosenType,
          ...(chosenType === 'Không thể đăng nhập'
            ? {
                loginAccountType,
                loginAccountIdentifier: loginAccountIdentifier.trim(),
                loginIssueType,
              }
            : {}),
          ...(humanToken ? { humanToken } : {}),
          ...(resendOtpToken ? { resendOtpToken } : {}),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        otpToken?: string;
        emailSent?: boolean;
        mockOtp?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.otpToken) {
        throw new Error(data.error || 'Không thể gửi mã OTP.');
      }
      setOtpToken(data.otpToken);
      setOtpEmailSent(data.emailSent !== false);
      setOtpMockCode(data.emailSent === false && data.mockOtp ? data.mockOtp : null);
      setOtpCode('');
      setOtpStep(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi gửi mã OTP.');
    } finally {
      setOtpSending(false);
    }
  };

  const finalizeSubmitTicket = async (verifiedOtp?: string) => {
    const cleanEmail = senderEmail.trim();
    const cleanConfirm = confirmSenderEmail.trim();
    const chosenType = supportType.trim();

    setSubmitState('loading');
    setErrorMsg(null);
    try {
      const result = await onSubmitSupport({
        displayName: displayName.trim(),
        robloxId: robloxId.trim(),
        senderEmail: cleanEmail,
        confirmSenderEmail: cleanConfirm,
        supportType: chosenType,
        description: description.trim(),
        otp: verifiedOtp,
        otpToken,
        ...(chosenType === 'Không thể đăng nhập' && loginAccountType && loginIssueType
          ? {
              loginAccountType,
              loginAccountIdentifier: loginAccountIdentifier.trim(),
              loginIssueType,
            }
          : {}),
      });

      setOtpStep(false);
      setOtpCode('');
      setOtpToken('');
      setLastIssuedTicket(result.ticketCode);
      setSubmitState('success');

      // Show green "Thành Công" button briefly, then clear all form inputs and refresh state
      resetTimerRef.current = window.setTimeout(async () => {
        resetTimerRef.current = null;
        setDisplayName('');
        setRobloxId('');
        setSenderEmail('');
        setConfirmSenderEmail('');
        setSupportType('');
        setLoginAccountType('');
        setLoginAccountIdentifier('');
        setLoginIssueType('');
        setDescription('');
        setLastIssuedTicket(null);
        setSubmitState('idle');
        await onRefreshState();
      }, 1800);
    } catch (err) {
      setSubmitState('idle');
      setErrorMsg(err instanceof Error ? err.message : 'Không thể gửi yêu cầu hỗ trợ.');
      if (otpStep) {
        window.setTimeout(() => {
          otpInputRef.current?.focus();
        }, 0);
      }
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const chosenType = supportType.trim();
    if (!chosenType) {
      setErrorMsg('Vui lòng chọn Loại hỗ trợ.');
      return;
    }

    const cleanEmail = senderEmail.trim();
    const cleanConfirm = confirmSenderEmail.trim();

    if (chosenType === 'Không thể đăng nhập') {
      if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        setErrorMsg('Địa chỉ Gmail bạn đã nhập chưa đúng định dạng.');
        return;
      }
      if (cleanEmail && cleanConfirm && cleanEmail.toLowerCase() !== cleanConfirm.toLowerCase()) {
        setErrorMsg('Gmail nhập lại xác nhận chưa khớp với Gmail của bạn.');
        return;
      }
      if (
        loginAccountType === 'gmail' &&
        loginAccountIdentifier.trim() &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginAccountIdentifier.trim())
      ) {
        setErrorMsg('Thông tin đăng nhập Gmail không đúng định dạng.');
        return;
      }

      // Cho phép mở thẳng trang AI hỗ trợ khôi phục tài khoản kể cả khi chưa đăng nhập hoặc chưa điền đủ form
      void startDedicatedAiRecovery(description.trim());
      return;
    }

    if (!displayName.trim()) {
      setErrorMsg('Vui lòng nhập Tên hiển thị.');
      return;
    }
    if (!robloxId.trim()) {
      setErrorMsg('Vui lòng nhập ID.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Vui lòng nhập địa chỉ Gmail hợp lệ của bạn.');
      return;
    }
    if (cleanEmail.toLowerCase() !== cleanConfirm.toLowerCase()) {
      setErrorMsg('Gmail nhập lại xác nhận không khớp với Gmail của bạn.');
      return;
    }
    if (chosenType === 'Lỗi nạp thẻ') {
      if (!description.trim()) {
        setErrorMsg('Vui lòng nhập Mô tả chi tiết sự cố nạp thẻ.');
        return;
      }
      setDedicatedAiCardView(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!description.trim()) {
      setErrorMsg('Vui lòng nhập Mô tả chi tiết.');
      return;
    }

    // Luôn mở bước "Tôi không phải người máy" cho mọi loại hỗ trợ khác, sau đó mới gửi mã OTP
    setHumanVerifyOpen(true);
  };

  const startDedicatedAiRecovery = async (userDescription = '') => {
    const cleanDesc = userDescription.trim();
    const hasPrefilledAccount = Boolean(loginAccountIdentifier.trim());
    const greetingText = hasPrefilledAccount
      ? `Xin chào ${displayName.trim() || 'bạn'}! Mình là Chuyên viên AI Hỗ Trợ Tài Khoản BATTLE ULTRA SEA. Mình đã tiếp nhận thông tin sự cố "${loginIssueType || 'Không thể đăng nhập'}" cho tài khoản ${loginAccountIdentifier.trim()} (${loginAccountType === 'gmail' ? 'Gmail' : loginAccountType === 'roblox' ? 'Roblox' : 'tài khoản'}).`
      : `Xin chào ${displayName.trim() || 'bạn'}! Mình là Chuyên viên AI Hỗ Trợ Tài Khoản BATTLE ULTRA SEA. Kể cả khi bạn không thể đăng nhập hoặc chưa điền biểu mẫu trước, mình vẫn sẽ trò chuyện và tự thu thập thông tin giúp bạn.\n\nĐể bắt đầu theo quy trình Roblox Support, bạn nhắn giúp mình biết:\n- Bạn đang gặp sự cố gì (Quên mật khẩu hay Tài khoản bị hack)?\n- Tài khoản của bạn đăng nhập bằng Gmail hay Roblox, và tên đăng nhập / Gmail bị mất là gì?\n- Địa chỉ Gmail bạn đang truy cập được để nhận mã OTP xác thực và phiếu hỗ trợ?`;

    const greetingMsg: AiChatMessage = {
      id: `ai-welcome-${Date.now()}`,
      role: 'assistant',
      text: greetingText,
    };

    const targetGmail =
      loginAccountType === 'gmail' && loginAccountIdentifier.trim()
        ? loginAccountIdentifier.trim()
        : senderEmail.trim();
    if (targetGmail) {
      setAiOtpGmail(targetGmail);
    }

    setDedicatedAiView(true);
    setAiError(null);
    setAiOtpToken('');
    setAiOtpMockCode(null);
    setAiReadyForOtp(false);
    setAiScheduledResult(null);
    setAiTicketResult(null);

    if (!cleanDesc) {
      setAiMessages([greetingMsg]);
      setAiSending(false);
      return;
    }

    const userMsg: AiChatMessage = {
      id: `user-desc-${Date.now() + 1}`,
      role: 'user',
      text: cleanDesc,
    };

    setAiMessages([greetingMsg, userMsg]);
    setAiSending(true);

    try {
      const res = await apiFetch('/api/support/ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          history: [
            { role: 'assistant', text: greetingText },
            { role: 'user', text: cleanDesc },
          ],
          message: cleanDesc,
          accountType: loginAccountType,
          accountIdentifier: loginAccountIdentifier.trim(),
          issueType: loginIssueType,
          gmail: targetGmail,
          displayName: displayName.trim() || loginAccountIdentifier.trim(),
          robloxId: robloxId.trim(),
          autoDispatchOtp: false,
        }),
      });

      const data = await readJsonSafe<{
        ok?: boolean;
        reply?: string;
        readyForOtp?: boolean;
        otpToken?: string;
        mockOtp?: string;
        emailSent?: boolean;
        extractedAccountType?: 'gmail' | 'roblox' | '';
        extractedAccountIdentifier?: string;
        extractedGmail?: string;
        extractedIssueType?: 'Quên mật khẩu' | 'Tài khoản bị hack' | '';
        error?: string;
      }>(res);

      if (data.otpToken) {
        setAiOtpToken(data.otpToken);
        setAiReadyForOtp(true);
      }
      if (data.mockOtp) {
        setAiOtpMockCode(data.mockOtp);
      }
      if (typeof data.emailSent === 'boolean') {
        setAiOtpEmailSent(data.emailSent);
      }
      if (data.extractedAccountType === 'gmail' || data.extractedAccountType === 'roblox') {
        setLoginAccountType(data.extractedAccountType);
      }
      if (data.extractedAccountIdentifier) {
        setLoginAccountIdentifier(data.extractedAccountIdentifier);
      }
      if (data.extractedGmail) {
        setAiOtpGmail(data.extractedGmail);
      }
      if (
        data.extractedIssueType === 'Quên mật khẩu' ||
        data.extractedIssueType === 'Tài khoản bị hack'
      ) {
        setLoginIssueType(data.extractedIssueType);
      }

      const replyText =
        data.ok && data.reply
          ? data.reply
          : `Mình đã ghi nhận sự cố "${loginIssueType || 'Không thể đăng nhập'}" của tài khoản ${loginAccountIdentifier.trim() || 'bạn vừa gửi'}.\n\nĐể hỗ trợ đúng bước như quy trình tài khoản, bạn cho mình hỏi nhanh:\n- Lần cuối bạn đăng nhập thành công vào tài khoản là khoảng khi nào?\n- Bạn hiện vẫn đang giữ quyền truy cập Gmail ${targetGmail || 'đã liên kết'} bình thường chứ?`;

      setAiMessages((prev) => [
        ...prev,
        {
          id: `ai-reply-${Date.now() + 2}`,
          role: 'assistant',
          text: replyText,
        },
      ]);
    } catch (_err) {
      setAiMessages((prev) => [
        ...prev,
        {
          id: `ai-reply-fallback-${Date.now() + 2}`,
          role: 'assistant',
          text: `Mình đã tiếp nhận mô tả sự cố "${loginIssueType || 'Không thể đăng nhập'}" của tài khoản ${loginAccountIdentifier.trim() || 'bạn vừa gửi'}.\n\nTrước khi tiến hành bước xác minh, bạn cho mình biết thêm lần cuối bạn vào được tài khoản là khi nào và hộp thư ${targetGmail || 'Gmail liên kết'} hiện vẫn nhận thư bình thường chứ?`,
        },
      ]);
    } finally {
      setAiSending(false);
    }
  };

  const submitSupportOtp = async (rawOtp: string) => {
    const cleanOtp = rawOtp.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setErrorMsg('Vui lòng nhập đủ 6 chữ số mã OTP.');
      return;
    }
    if (verifyingOtpRef.current) return;
    verifyingOtpRef.current = true;
    try {
      await finalizeSubmitTicket(cleanOtp);
    } finally {
      verifyingOtpRef.current = false;
    }
  };

  const handleOtpInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextOtp = e.target.value.replace(/\D/g, '').slice(0, 6);
    setOtpCode(nextOtp);
    setErrorMsg(null);
    if (nextOtp.length === 6) {
      void submitSupportOtp(nextOtp);
    }
  };

  const resetAiRecoverySession = () => {
    const greetingText = `Xin chào ${displayName.trim() || 'bạn'}! Tôi là Trợ Lý AI Khôi Phục Tài Khoản BATTLE ULTRA SEA. Tôi sẵn sàng hỗ trợ tiếp nhận sự cố "${loginIssueType || 'đăng nhập'}" của tài khoản ${loginAccountIdentifier.trim() || ''}.`;
    setAiMessages([
      {
        id: `ai-welcome-${Date.now()}`,
        role: 'assistant',
        text: greetingText,
      },
      ...(description.trim()
        ? [
            {
              id: `user-desc-${Date.now() + 1}`,
              role: 'user' as const,
              text: description.trim(),
            },
          ]
        : []),
    ]);
    setAiInput('');
    setAiReadyForOtp(false);
    setAiError(null);
    setAiOtpToken('');
    setAiOtpCode('');
    setAiOtpMockCode(null);
    setAiOtpEmailSent(true);
    setAiOtpSmtpConfigured(true);
    setAiScheduledResult(null);
    setAiTicketResult(null);
  };

  const handleSendAiChat = async () => {
    const cleanText = aiInput.trim();
    if (!cleanText || aiSending || aiTicketResult || aiScheduledResult) return;
    const userMsg: AiChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: cleanText,
    };
    const nextHistory = [...aiMessages, userMsg];
    setAiMessages(nextHistory);
    setAiInput('');
    setAiError(null);
    setAiSending(true);

    const targetGmail =
      loginAccountType === 'gmail' && loginAccountIdentifier.trim()
        ? loginAccountIdentifier.trim()
        : senderEmail.trim() || aiOtpGmail.trim();

    try {
      const res = await apiFetch('/api/support/ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          history: aiMessages.map((m) => ({ role: m.role, text: m.text })),
          message: cleanText,
          accountType: loginAccountType,
          accountIdentifier: loginAccountIdentifier.trim(),
          issueType: loginIssueType,
          gmail: targetGmail,
          displayName: displayName.trim() || loginAccountIdentifier.trim(),
          robloxId: robloxId.trim(),
          otpToken: aiOtpToken,
          ticketLocked: Boolean(aiTicketResult),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        reply?: string;
        verified?: boolean;
        chatLocked?: boolean;
        ticketCode?: string;
        emailDispatched?: boolean;
        smtpConfigured?: boolean;
        ratingToken?: string;
        finalMessage?: string;
        readyForOtp?: boolean;
        otpToken?: string;
        mockOtp?: string;
        emailSent?: boolean;
        scheduledReset?: {
          id: string;
          targetIdentifier: string;
          targetAuthType: 'gmail' | 'roblox';
          verifiedGmail: string;
          sendAt: string;
        };
        extractedAccountType?: 'gmail' | 'roblox' | '';
        extractedAccountIdentifier?: string;
        extractedGmail?: string;
        extractedIssueType?: 'Quên mật khẩu' | 'Tài khoản bị hack' | '';
        error?: string;
      }>(res);
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'Trợ Lý AI không phản hồi được. Vui lòng thử lại.');
      }

      if (data.verified) {
        if (data.scheduledReset) {
          setAiScheduledResult(data.scheduledReset);
        }
        setAiTicketResult({
          ticketCode: data.ticketCode || 'TICKET-AI',
          verifiedGmail: data.scheduledReset?.verifiedGmail || data.extractedGmail || targetGmail,
          ratingToken: data.ratingToken || '',
          emailDispatched: Boolean(data.emailDispatched),
          smtpConfigured: data.smtpConfigured !== false,
        });
        setAiOtpToken('');
        setAiOtpMockCode(null);
        setAiMessages((prev) => [
          ...prev,
          {
            id: `ai-verified-${Date.now()}`,
            role: 'assistant',
            text:
              data.reply ||
              data.finalMessage ||
              'Đã xác thực OTP và gửi phiếu hỗ trợ đến Gmail. Bạn vui lòng đánh giá phiên hỗ trợ ở khung bên dưới!',
            isFinalOfficialNotice: true,
          },
        ]);
        return;
      }

      if (data.otpToken) {
        setAiOtpToken(data.otpToken);
      }
      if (data.mockOtp) {
        setAiOtpMockCode(data.mockOtp);
      }
      if (typeof data.emailSent === 'boolean') {
        setAiOtpEmailSent(data.emailSent);
      }

      if (data.extractedAccountType === 'gmail' || data.extractedAccountType === 'roblox') {
        setLoginAccountType(data.extractedAccountType);
      }
      if (data.extractedAccountIdentifier) {
        setLoginAccountIdentifier(data.extractedAccountIdentifier);
      }
      if (data.extractedGmail) {
        setAiOtpGmail(data.extractedGmail);
      }
      if (
        data.extractedIssueType === 'Quên mật khẩu' ||
        data.extractedIssueType === 'Tài khoản bị hack'
      ) {
        setLoginIssueType(data.extractedIssueType);
      }
      if (data.readyForOtp) {
        setAiReadyForOtp(true);
      }

      setAiMessages((prev) => [
        ...prev,
        {
          id: `ai-${Date.now()}`,
          role: 'assistant',
          text: data.reply!,
        },
      ]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Lỗi kết nối Trợ Lý AI.');
    } finally {
      setAiSending(false);
    }
  };

  const handleRequestAiOtp = async () => {
    if (aiOtpSending || aiScheduledResult) return;
    setAiError(null);

    const targetType = loginAccountType || 'gmail';
    const targetId =
      loginAccountIdentifier.trim() || (targetType === 'gmail' ? aiOtpGmail.trim() : '');
    const targetGmail =
      aiOtpGmail.trim() || (targetType === 'gmail' ? targetId : '') || senderEmail.trim();
    const targetIssue = loginIssueType || 'Quên mật khẩu';

    if (!targetId) {
      setAiError('Vui lòng nhập Tên đăng nhập / Gmail của tài khoản bị mất ở phía trên trước.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetGmail)) {
      setAiError('Vui lòng nhập địa chỉ Gmail hợp lệ để nhận mã OTP xác thực.');
      return;
    }

    if (!loginAccountType) setLoginAccountType(targetType);
    if (!loginAccountIdentifier.trim()) setLoginAccountIdentifier(targetId);
    if (!aiOtpGmail.trim()) setAiOtpGmail(targetGmail);

    setAiOtpSending(true);
    try {
      const res = await apiFetch('/api/support/ai-request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gmail: targetGmail,
          accountType: targetType,
          accountIdentifier: targetId,
          issueType: targetIssue,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        otpToken?: string;
        emailSent?: boolean;
        smtpConfigured?: boolean;
        mockOtp?: string;
        error?: string;
      }>(res);
      if (!res.ok || !data.otpToken) {
        throw new Error(data.error || 'Không thể gửi mã OTP xác thực Gmail.');
      }

      setAiOtpToken(data.otpToken);
      setAiOtpEmailSent(data.emailSent !== false);
      setAiOtpSmtpConfigured(data.smtpConfigured !== false);
      setAiOtpMockCode(data.emailSent === false && data.mockOtp ? data.mockOtp : null);
      setAiOtpCode('');
      setAiReadyForOtp(true);

      setAiMessages((prev) => [
        ...prev,
        {
          id: `ai-otp-sent-${Date.now()}`,
          role: 'assistant',
          text:
            data.emailSent !== false
              ? `Mình đã gửi mã OTP 6 chữ số tới Gmail ${targetGmail}. Bạn hãy kiểm tra hộp thư (kể cả Spam) rồi nhập mã OTP vào ô xác thực bên dưới để mình kiểm tra nhé!`
              : `Máy chủ chưa cấu hình SMTP gửi Gmail — bạn hãy nhập mã OTP hiển thị ở khung vàng bên dưới để mình kiểm tra xác thực nhé!`,
        },
      ]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Lỗi gửi mã OTP xác thực.');
    } finally {
      setAiOtpSending(false);
    }
  };

  const handleVerifyAiOtp = async (rawOtp?: string) => {
    const cleanOtp = (rawOtp ?? aiOtpCode).replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setAiError('Vui lòng nhập đủ 6 chữ số mã OTP.');
      return;
    }
    if (!aiOtpToken || aiOtpVerifyingRef.current || aiScheduledResult) return;
    aiOtpVerifyingRef.current = true;
    setAiOtpVerifying(true);
    setAiError(null);
    try {
      const res = await apiFetch('/api/support/ai-verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          otp: cleanOtp,
          otpToken: aiOtpToken,
          history: aiMessages.map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        verified?: boolean;
        ticketCode?: string;
        emailDispatched?: boolean;
        smtpConfigured?: boolean;
        ratingToken?: string;
        aiCheckMessage?: string;
        finalMessage?: string;
        scheduledReset?: {
          targetIdentifier: string;
          targetAuthType: 'gmail' | 'roblox';
          verifiedGmail: string;
          sendAt: string;
        };
        error?: string;
      }>(res);
      if (!res.ok || !data.verified || !data.finalMessage) {
        throw new Error(data.error || 'Mã OTP không chính xác hoặc xác thực thất bại.');
      }

      setAiOtpToken('');
      setAiOtpCode('');
      setAiOtpMockCode(null);
      if (data.scheduledReset) {
        setAiScheduledResult(data.scheduledReset);
      }
      setAiTicketResult({
        ticketCode: data.ticketCode || 'TICKET-AI',
        verifiedGmail: data.scheduledReset?.verifiedGmail || aiOtpGmail || senderEmail,
        ratingToken: data.ratingToken || '',
        emailDispatched: Boolean(data.emailDispatched),
        smtpConfigured: data.smtpConfigured !== false,
      });

      setAiMessages((prev) => [
        ...prev,
        {
          id: `user-otp-${Date.now()}`,
          role: 'user',
          text: `Đã gửi mã OTP xác thực: ${cleanOtp}`,
        },
        ...(data.aiCheckMessage
          ? [
              {
                id: `ai-check-${Date.now() + 1}`,
                role: 'assistant' as const,
                text: data.aiCheckMessage,
              },
            ]
          : []),
        {
          id: `ai-final-${Date.now() + 2}`,
          role: 'assistant' as const,
          text: data.finalMessage!,
          isFinalOfficialNotice: true,
        },
      ]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Lỗi xác minh OTP với Trợ Lý AI.');
    } finally {
      setAiOtpVerifying(false);
      aiOtpVerifyingRef.current = false;
    }
  };

  if (dedicatedAiCardView) {
    return (
      <CardSupportAiView
        displayName={displayName.trim()}
        robloxId={robloxId.trim()}
        senderEmail={senderEmail.trim()}
        initialSerial={cardErrorSerial}
        initialCode={cardErrorCode}
        initialOrderCode={cardErrorOrderCode}
        initialAmount={cardErrorAmount}
        initialIssueCategory={cardErrorIssueType}
        initialDescription={description.trim()}
        authToken={authToken}
        onBack={() => setDedicatedAiCardView(false)}
        onRefreshState={onRefreshState}
        onReturnToAnnouncement={() => {
          setDedicatedAiCardView(false);
          if (onReturnToAnnouncement) {
            onReturnToAnnouncement();
          } else {
            window.location.hash = '#/';
          }
        }}
      />
    );
  }

  if (dedicatedAiView) {
    return (
      <div className="mx-auto w-full max-w-4xl px-3.5 pb-16 pt-4 sm:px-6 sm:pb-20 sm:pt-6 space-y-5">
        {/* Navigation / Back Button Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <button
            type="button"
            onClick={() => setDedicatedAiView(false)}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-[#071222] px-4 py-2.5 text-xs font-bold text-slate-300 hover:border-cyan-400 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4 text-cyan-400" />
            <span>Quay lại biểu mẫu hỗ trợ</span>
          </button>
          <div className="inline-flex items-center gap-2 rounded-full border border-cyan-400/40 bg-cyan-500/10 px-3 py-1 text-xs font-bold text-cyan-300">
            <Sparkles className="h-3.5 w-3.5 animate-pulse text-cyan-400" />
            <span>Trang AI Khôi Phục Riêng Biệt</span>
          </div>
        </div>

        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          {!logoError ? (
            <img
              src="/assets/aistudio/BATTLE_ULTRA_SEA_dd84808b.png"
              alt="Logo BATTLE ULTRA SEA"
              referrerPolicy="no-referrer"
              onError={() => setLogoError(true)}
              className="h-20 w-auto object-contain drop-shadow-[0_10px_22px_rgba(6,182,212,0.25)] sm:h-24"
            />
          ) : (
            <div className="flex items-center gap-2 text-white">
              <Anchor className="h-7 w-7 text-amber-400" />
              <span className="font-display text-xl sm:text-2xl font-extrabold">BATTLE ULTRA SEA</span>
            </div>
          )}
          <h1 className="mt-2 font-display text-xl sm:text-2xl font-extrabold tracking-tight text-white">
            Trợ Lý AI Hỗ Trợ Tài Khoản
          </h1>
          <p className="mt-1 text-xs text-slate-400 max-w-xl">
            Hỏi đáp &amp; kiểm tra sự cố từng bước theo quy trình hỗ trợ chuẩn · Chỉ xác minh OTP Gmail khi bạn sẵn sàng
          </p>
        </div>

        {/* Account & Issue Summary Card */}
        <div className="rounded-2xl border border-cyan-500/30 bg-[#0b192d]/90 p-4 sm:p-5 backdrop-blur-md">
          <div className="mb-2 flex items-center gap-2 text-xs font-bold text-cyan-300">
            <ShieldCheck className="h-4 w-4" />
            <span>Hồ Sơ Yêu Cầu Khôi Phục Tài Khoản</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl border border-slate-700/80 bg-[#071222] p-2.5">
              <span className="text-[11px] text-slate-400 block">Người gửi:</span>
              <strong className="text-white truncate block">
                {displayName.trim() || loginAccountIdentifier.trim() || 'Khách (chưa đăng nhập)'}
              </strong>
              <span className="text-[10px] text-slate-500">
                {robloxId.trim() ? `ID: ${robloxId.trim()}` : 'Không bắt buộc khi mất tài khoản'}
              </span>
            </div>
            <div className="rounded-xl border border-slate-700/80 bg-[#071222] p-2.5">
              <span className="text-[11px] text-slate-400 block">Gmail liên hệ:</span>
              <strong className="text-cyan-300 truncate font-mono block">
                {aiOtpGmail.trim() || senderEmail.trim() || 'Đang thu thập qua AI...'}
              </strong>
            </div>
            <div className="rounded-xl border border-slate-700/80 bg-[#071222] p-2.5">
              <span className="text-[11px] text-slate-400 block">Tài khoản cần khôi phục:</span>
              <strong className="text-amber-300 truncate font-mono block">
                {loginAccountIdentifier.trim() || 'Đang thu thập qua AI...'}
              </strong>
              <span className="text-[10px] text-amber-400/80">
                Loại:{' '}
                {loginAccountType === 'gmail'
                  ? 'Gmail'
                  : loginAccountType === 'roblox'
                  ? 'Roblox'
                  : 'Chưa chọn'}
              </span>
            </div>
            <div className="rounded-xl border border-slate-700/80 bg-[#071222] p-2.5">
              <span className="text-[11px] text-slate-400 block">Lý do sự cố:</span>
              <strong className="text-rose-300 truncate block">
                {loginIssueType || 'Đang thu thập qua AI...'}
              </strong>
              <span className="text-[10px] text-slate-500">Không thể đăng nhập</span>
            </div>
          </div>
        </div>

        {/* AI Chat Box Container */}
        <div className="rounded-2xl border border-cyan-500/40 bg-[#0b192d] p-4 sm:p-6 space-y-4 shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/60 pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
                <Bot className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-bold text-white">
                  Hộp Thoại Chuyên Viên AI Hỗ Trợ Tài Khoản
                </h3>
                <p className="text-[11px] text-slate-400">
                  AI sẽ trò chuyện, hỏi rõ tình huống và chỉ gửi mã OTP khi cần xác minh chính chủ
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={resetAiRecoverySession}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-600/80 bg-[#071222] px-3 py-1 text-xs font-semibold text-slate-300 hover:border-cyan-400/60 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Làm mới hội thoại</span>
            </button>
          </div>

          {/* 3-step Roblox Support Progress */}
          <div className="grid grid-cols-3 gap-2 text-[11px] font-semibold">
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
                !aiOtpToken && !aiTicketResult
                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              }`}
            >
              1. Thu thập thông tin
            </div>
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
                aiTicketResult
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : aiOtpToken
                  ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                  : 'border-slate-700/70 bg-[#071222] text-slate-500'
              }`}
            >
              2. Xác thực OTP Gmail
            </div>
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-center transition-colors ${
                aiTicketResult
                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                  : 'border-slate-700/70 bg-[#071222] text-slate-500'
              }`}
            >
              3. Gửi phiếu &amp; Đánh giá
            </div>
          </div>

          {/* Transcript */}
          <div className="h-96 sm:h-[420px] overflow-y-auto space-y-3 rounded-xl border border-slate-800 bg-[#071222] p-4">
            {aiMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-400">
                  {msg.role === 'assistant' ? (
                    <>
                      <Bot className="h-3 w-3 text-cyan-400" />
                      <span className="font-semibold text-cyan-300">Trợ Lý AI</span>
                    </>
                  ) : (
                    <>
                      <span className="font-semibold text-amber-300">{displayName || 'Bạn'}</span>
                    </>
                  )}
                </div>
                <div
                  className={`max-w-[90%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-xs sm:text-sm leading-relaxed whitespace-pre-line ${
                    msg.isFinalOfficialNotice
                      ? 'border border-emerald-400/80 bg-emerald-950/80 font-extrabold tracking-wide text-emerald-200 shadow-xl'
                      : msg.role === 'user'
                      ? 'border border-amber-400/40 bg-amber-500/15 text-amber-100 rounded-tr-xs'
                      : 'border border-slate-700/80 bg-[#0d1e36] text-slate-100 rounded-tl-xs shadow-md'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            ))}
            {aiSending && (
              <div className="flex flex-col items-start">
                <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-cyan-400">
                  <Bot className="h-3 w-3 animate-spin text-cyan-400" />
                  <span className="font-semibold">Trợ Lý AI đang phản hồi chi tiết mô tả của bạn...</span>
                </div>
                <div className="rounded-2xl rounded-tl-xs border border-slate-700/80 bg-[#0d1e36] px-4 py-3 text-xs text-cyan-300 animate-pulse">
                  Đang phân tích thông tin và kiểm tra tài khoản...
                </div>
              </div>
            )}
            <div ref={aiChatEndRef} />
          </div>

          {aiError && (
            <div className="rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-xs text-red-200">
              {aiError}
            </div>
          )}

          {!aiTicketResult && aiOtpToken && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
              <div className="text-slate-200">
                <span className="font-semibold text-amber-300">Đang chờ xác thực OTP:</span>{' '}
                {aiOtpEmailSent
                  ? `Nhập mã 6 chữ số đã gửi tới ${aiOtpGmail || senderEmail} vào khung chat bên dưới.`
                  : `Máy chủ chưa bật SMTP — mã OTP thử nghiệm: `}
                {!aiOtpEmailSent && aiOtpMockCode && (
                  <strong className="font-mono text-amber-300">{aiOtpMockCode}</strong>
                )}
              </div>
              <button
                type="button"
                disabled={aiOtpSending || aiSending}
                onClick={() => void handleRequestAiOtp()}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-amber-400/50 bg-[#071222] px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:border-amber-300 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{aiOtpSending ? 'Đang gửi lại...' : 'Gửi lại OTP'}</span>
              </button>
            </div>
          )}

          {/* Composer slot: locked and replaced by inline Roblox Support rating widget once ticket is sent */}
          {aiTicketResult ? (
            <SupportChatRatingBar
              ticketCode={aiTicketResult.ticketCode}
              verifiedGmail={aiTicketResult.verifiedGmail}
              ratingToken={aiTicketResult.ratingToken}
              emailDispatched={aiTicketResult.emailDispatched}
              smtpConfigured={aiTicketResult.smtpConfigured}
              onResetChat={resetAiRecoverySession}
              onBack={() => setDedicatedAiView(false)}
              backLabel="Quay lại biểu mẫu hỗ trợ"
            />
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                disabled={aiSending}
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendAiChat();
                  }
                }}
                placeholder={
                  aiOtpToken
                    ? 'Nhập mã OTP 6 chữ số đã gửi về Gmail hoặc hỏi thêm...'
                    : 'Trả lời AI để thu thập đủ thông tin & tự động gửi OTP...'
                }
                className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                disabled={aiSending || !aiInput.trim()}
                onClick={() => void handleSendAiChat()}
                className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-cyan-400/70 bg-cyan-500/25 px-5 py-3 text-xs font-extrabold text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-50 cursor-pointer shrink-0 transition-colors"
              >
                <Send className="h-4 w-4" />
                <span>Gửi</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-3.5 pb-12 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      {/* Compact Brand Header */}
      <div className="mb-5 flex flex-col items-center text-center sm:mb-7">
        {!logoError ? (
          <img
            src="/assets/aistudio/BATTLE_ULTRA_SEA_dd84808b.png"
            alt="Logo BATTLE ULTRA SEA"
            referrerPolicy="no-referrer"
            onError={() => setLogoError(true)}
            className="h-24 w-auto object-contain drop-shadow-[0_10px_22px_rgba(6,182,212,0.25)] sm:h-28"
          />
        ) : (
          <div className="flex items-center gap-2 text-white">
            <Anchor className="h-7 w-7 text-amber-400" />
            <span className="font-display text-xl sm:text-2xl font-extrabold">BATTLE ULTRA SEA</span>
          </div>
        )}
        <h1 className="mt-3 font-display text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
          Trung Tâm Hỗ Trợ Người Chơi
        </h1>
      </div>



      {/* Recipient Gmail Card (Visible ONLY to Owner) */}
      {isOwner && (
        <section className="mb-5 rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-4 sm:mb-6 sm:p-6">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-400">
            <Mail className="h-4 w-4 text-cyan-400 shrink-0" />
            <span>Gmail nhận phiếu hỗ trợ</span>
          </div>

          {!editingEmail ? (
            <div className="mt-2 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex flex-wrap items-center gap-2">
                  <span className="truncate font-mono text-xs sm:text-sm font-semibold text-white">
                    {supportConfig.recipientEmail || 'battleultraseasupport@gmail.com'}
                  </span>
                  <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
                    Chính
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraftEmail(
                      supportConfig.recipientEmail || 'battleultraseasupport@gmail.com'
                    );
                    setDraftAdditionalEmails(supportConfig.additionalRecipientEmails || []);
                    setNewAdditionalEmailInput('');
                    setEditingEmail(true);
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-600 bg-[#071222] px-3 py-1.5 text-xs font-semibold text-amber-300 hover:border-amber-400/60 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Edit Gmail</span>
                </button>
              </div>
              {Array.isArray(supportConfig.additionalRecipientEmails) &&
                supportConfig.additionalRecipientEmails.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-700/50">
                    <span className="text-[11px] font-medium text-slate-400">
                      Nhận thông báo thêm:
                    </span>
                    {supportConfig.additionalRecipientEmails.map((extraEmail) => (
                      <span
                        key={extraEmail}
                        className="rounded-md border border-slate-600/70 bg-[#071222] px-2.5 py-1 font-mono text-xs text-slate-200"
                      >
                        {extraEmail}
                      </span>
                    ))}
                  </div>
                )}
            </div>
          ) : (
            <div className="mt-2.5 space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Gmail chính
                </label>
                <input
                  type="email"
                  value={draftEmail}
                  onChange={(e) => setDraftEmail(e.target.value)}
                  placeholder="nhap-gmail@gmail.com"
                  className="min-w-0 w-full rounded-xl border border-slate-600 bg-[#071222] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                  Gmail nhận thông báo thêm
                </label>
                {draftAdditionalEmails.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {draftAdditionalEmails.map((extraEmail) => (
                      <span
                        key={extraEmail}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-[#071222] px-2.5 py-1 font-mono text-xs text-slate-200"
                      >
                        <span>{extraEmail}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftAdditionalEmails((prev) =>
                              prev.filter((item) => item !== extraEmail)
                            )
                          }
                          aria-label={`Xóa ${extraEmail}`}
                          className="text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    value={newAdditionalEmailInput}
                    onChange={(e) => setNewAdditionalEmailInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddDraftAdditionalEmail();
                      }
                    }}
                    placeholder="them-gmail-nhan-thong-bao@gmail.com"
                    className="min-w-0 flex-1 rounded-xl border border-slate-600 bg-[#071222] px-3.5 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddDraftAdditionalEmail}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3.5 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 cursor-pointer shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Thêm Gmail</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:flex sm:items-center">
                <ConfirmButton
                  label="Xác Nhận"
                  state={savingEmail ? 'loading' : 'idle'}
                  onClick={handleSaveEmail}
                  className="w-full sm:w-auto px-4 py-2.5 text-xs"
                />
                <DeclineButton
                  label="Từ Chối"
                  onClick={() => setEditingEmail(false)}
                  className="w-full sm:w-auto px-4 py-2.5 text-xs"
                />
              </div>
            </div>
          )}

          {isStrictOwner && (
            <div className="mt-4 border-t border-slate-700/60 pt-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="text-xs text-slate-300">
                  <span className="font-semibold text-slate-200">Gửi OTP qua Gmail (SMTP): </span>
                  {smtpConfigured === null ? (
                    <span className="text-slate-400">Đang kiểm tra...</span>
                  ) : smtpConfigured ? (
                    <span className="font-semibold text-emerald-300">
                      Đã cấu hình{smtpUserMasked ? ` (${smtpUserMasked})` : ''}
                    </span>
                  ) : (
                    <span className="font-semibold text-amber-300">
                      Chưa bật — cần thêm SMTP_USER &amp; SMTP_PASS trên máy chủ để gửi về hộp thư Gmail
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={smtpTesting}
                  onClick={() => void handleTestSmtpEmail()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>{smtpTesting ? 'Đang gửi thử...' : 'Gửi thử OTP về Gmail'}</span>
                </button>
              </div>
              {smtpTestNotice && (
                <div
                  className={`rounded-xl border px-3 py-2 text-xs ${
                    smtpTestNotice.ok
                      ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                      : 'border-amber-500/40 bg-amber-950/40 text-amber-200'
                  }`}
                >
                  {smtpTestNotice.text}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Quick AI Entry for users who cannot log in */}
      <section className="mb-5 rounded-2xl border border-cyan-500/40 bg-gradient-to-r from-[#091b33] via-[#0d223f] to-[#091b33] p-4 sm:p-5 shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-white">
                Không thể đăng nhập vào tài khoản?
              </h2>
              <p className="mt-0.5 text-xs text-slate-300 leading-relaxed">
                Không cần đăng nhập hay điền trước biểu mẫu — Trợ Lý AI sẽ hỏi từng bước, thu thập thông tin và gửi OTP xác minh ngay.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSupportType('Không thể đăng nhập');
              setErrorMsg(null);
              void startDedicatedAiRecovery(description.trim());
            }}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-cyan-400/70 bg-cyan-500/20 px-4 py-2.5 text-xs font-extrabold text-cyan-100 hover:bg-cyan-500/30 transition-colors cursor-pointer shrink-0"
          >
            <Sparkles className="h-4 w-4 text-cyan-300" />
            <span>Chat AI Khôi Phục Ngay</span>
          </button>
        </div>
      </section>

      {/* Main Support Form */}
      <section className="rounded-2xl border border-slate-700/60 bg-[#0d1e36] p-4 sm:p-8 shadow-2xl">
        {errorMsg && (
          <div className="mb-5 rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-3 text-sm text-red-200">
            {errorMsg}
          </div>
        )}

        {lastIssuedTicket && submitState === 'success' && (
          <div className="mb-5 flex items-center gap-3 rounded-xl border border-emerald-500/50 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-200">
            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
            <span>
              Đã gửi thành công với mã phiếu{' '}
              <strong className="font-mono text-white">{lastIssuedTicket}</strong>. Đang làm mới trang...
            </span>
          </div>
        )}

        {otpStep ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-5 w-5 text-amber-400 shrink-0" />
              <h2 className="font-display text-lg font-bold text-white">
                Nhập Mã OTP Xác Nhận Gửi Hỗ Trợ
              </h2>
            </div>

            <p className="text-xs leading-relaxed text-slate-300">
              {otpEmailSent ? (
                <>
                  Mã OTP 6 số đã được gửi tới Gmail{' '}
                  <strong className="font-mono text-white">{senderEmail.trim()}</strong> cho yêu cầu{' '}
                </>
              ) : (
                <>
                  Máy chủ chưa cấu hình SMTP gửi Gmail — dùng mã OTP hiển thị bên dưới để xác nhận{' '}
                </>
              )}
              <strong className="text-amber-300">
                {supportType === 'Không thể đăng nhập'
                  ? `Không thể đăng nhập · ${loginAccountType === 'gmail' ? 'Gmail' : 'Roblox'} (${loginAccountIdentifier.trim()}) · ${loginIssueType}`
                  : supportType}
              </strong>
              . Vui lòng nhập mã OTP bên dưới để hoàn tất gửi phiếu hỗ trợ.
            </p>

            {!otpEmailSent && otpMockCode && (
              <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-2.5 text-center">
                <span className="text-xs text-amber-200">Mã OTP xác nhận của bạn: </span>
                <span className="font-mono text-base font-bold tracking-widest text-amber-300">
                  {otpMockCode}
                </span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitSupportOtp(otpCode);
              }}
              className="space-y-4"
            >
              <div>
                <label
                  htmlFor="support-otp-code"
                  className="mb-1.5 block text-xs font-semibold text-slate-200"
                >
                  Mã OTP (6 chữ số)
                </label>
                <input
                  ref={otpInputRef}
                  id="support-otp-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  readOnly={submitState === 'loading'}
                  value={otpCode}
                  onChange={handleOtpInputChange}
                  placeholder="000000"
                  className="w-full rounded-xl border border-amber-400/60 bg-[#071222] px-4 py-3 text-center font-mono text-xl sm:text-2xl font-bold tracking-[0.28em] sm:tracking-[0.45em] text-amber-300 placeholder-slate-600 focus:border-amber-400 focus:outline-none"
                />
                <p className="mt-2 text-center text-[11px] text-slate-400">
                  {submitState === 'loading'
                    ? 'Đang xác minh mã OTP và gửi phiếu hỗ trợ...'
                    : 'Nhập đủ 6 chữ số sẽ tự động xác nhận và gửi phiếu hỗ trợ ngay.'}
                </p>
              </div>

              <ConfirmButton
                type="submit"
                label="Xác Nhận OTP & Gửi Hỗ Trợ"
                successLabel="Thành Công"
                state={submitState}
                className="w-full py-3.5 text-sm"
              />
            </form>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-700/60 pt-3">
              <button
                type="button"
                disabled={submitState === 'loading' || otpSending}
                onClick={() => {
                  setOtpStep(false);
                  setErrorMsg(null);
                }}
                className="min-h-[40px] text-xs font-semibold text-slate-400 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Quay lại
              </button>
              <button
                type="button"
                disabled={submitState === 'loading' || otpSending}
                onClick={() => void requestSupportOtp(undefined, otpToken)}
                className="min-h-[40px] text-xs font-semibold text-cyan-300 hover:text-cyan-200 underline underline-offset-4 cursor-pointer disabled:opacity-50"
              >
                {otpSending ? 'Đang gửi lại OTP...' : 'Gửi lại mã OTP 6 số'}
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmitForm} className="space-y-4 sm:space-y-5">
          {/* 1. Tên hiển thị (+ Roblox) */}
          <div>
            <label
              htmlFor="support-display-name"
              className="mb-2 block text-sm font-semibold text-slate-200"
            >
              Tên hiển thị
              {supportType === 'Không thể đăng nhập' && (
                <span className="ml-2 text-xs font-normal text-cyan-300/90">
                  (Tùy chọn — AI có thể hỏi trong chat)
                </span>
              )}
            </label>
            <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
              <input
                id="support-display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Nhập tên hiển thị trong game..."
                className="min-w-0 w-full bg-transparent px-3.5 sm:px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none"
              />
              <span className="border-l border-slate-700/80 bg-[#0b192d] px-3 sm:px-4 py-3 font-mono text-xs font-bold text-cyan-300 shrink-0">
                Roblox
              </span>
            </div>
          </div>

          {/* 2. ID (+ Roblox) */}
          <div>
            <label
              htmlFor="support-roblox-id"
              className="mb-2 block text-sm font-semibold text-slate-200"
            >
              ID
              {supportType === 'Không thể đăng nhập' && (
                <span className="ml-2 text-xs font-normal text-cyan-300/90">
                  (Tùy chọn nếu bạn không nhớ ID)
                </span>
              )}
            </label>
            <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-[#071222] focus-within:border-amber-400">
              <input
                id="support-roblox-id"
                type="text"
                value={robloxId}
                onChange={(e) => setRobloxId(e.target.value)}
                placeholder="Nhập ID tài khoản..."
                className="min-w-0 w-full bg-transparent px-3.5 sm:px-4 py-3 font-mono text-sm text-white placeholder-slate-500 focus:outline-none"
              />
              <span className="border-l border-slate-700/80 bg-[#0b192d] px-3 sm:px-4 py-3 font-mono text-xs font-bold text-cyan-300 shrink-0">
                Roblox
              </span>
            </div>
          </div>

          {/* 3. Nhập Gmail của người dùng */}
          <div>
            <label
              htmlFor="support-sender-email"
              className="mb-2 block text-sm font-semibold text-slate-200"
            >
              Gmail của bạn
              {supportType === 'Không thể đăng nhập' && (
                <span className="ml-2 text-xs font-normal text-cyan-300/90">
                  (Tùy chọn — có thể nhắn trực tiếp cho AI)
                </span>
              )}
            </label>
            <input
              id="support-sender-email"
              type="email"
              value={senderEmail}
              onChange={(e) => setSenderEmail(e.target.value)}
              placeholder="Nhập địa chỉ Gmail của bạn..."
              className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>

          {/* 4. Nhập lại Gmail xác nhận */}
          <div>
            <label
              htmlFor="support-confirm-email"
              className="mb-2 block text-sm font-semibold text-slate-200"
            >
              Nhập lại Gmail xác nhận
              {supportType === 'Không thể đăng nhập' && (
                <span className="ml-2 text-xs font-normal text-cyan-300/90">
                  (Tùy chọn)
                </span>
              )}
            </label>
            <input
              id="support-confirm-email"
              type="email"
              value={confirmSenderEmail}
              onChange={(e) => setConfirmSenderEmail(e.target.value)}
              placeholder="Nhập lại đúng địa chỉ Gmail ở trên để xác nhận..."
              className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>

          {/* 5. Loại hỗ trợ */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 sm:gap-3">
              <label
                htmlFor="support-category"
                className="text-sm font-semibold text-slate-200"
              >
                Loại hỗ trợ
              </label>
              {isOwner && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftCategories([...supportConfig.categories]);
                    setEditingCategories((prev) => !prev);
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#071222] px-3 py-1 text-xs font-semibold text-amber-300 hover:border-amber-400/60 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Pencil className="h-3 w-3" />
                  <span>{editingCategories ? 'Đóng chỉnh sửa' : 'Tự thêm / Sửa loại'}</span>
                </button>
              )}
            </div>

            <select
              id="support-category"
              value={supportType}
              onChange={(e) => {
                const next = e.target.value;
                setSupportType(next);
                if (next !== 'Không thể đăng nhập') {
                  setLoginAccountType('');
                  setLoginAccountIdentifier('');
                  setLoginIssueType('');
                }
              }}
              className="w-full rounded-xl border border-slate-700 bg-[#071222] px-3.5 sm:px-4 py-3 text-sm text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="">-Loại Hỗ Trợ-</option>
              {displayCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            {isOwner && editingCategories && (
              <div className="mt-3 rounded-xl border border-amber-400/35 bg-[#071222] p-3.5 sm:p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newCategoryInput}
                    onChange={(e) => setNewCategoryInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddDraftCategory();
                      }
                    }}
                    placeholder="Nhập loại hỗ trợ mới muốn thêm..."
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0d1e36] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddDraftCategory}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-400/15 px-3.5 py-2 text-xs font-bold text-amber-200 hover:bg-amber-400/25 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Thêm</span>
                  </button>
                </div>

                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {draftCategories.map((cat, idx) => (
                    <div
                      key={`${cat}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d1e36] px-3 py-2 text-sm text-slate-200"
                    >
                      <span className="truncate">{cat}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftCategories((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="Xóa loại hỗ trợ"
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center text-slate-400 hover:text-red-400 cursor-pointer shrink-0"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-2 sm:flex sm:items-center sm:justify-end sm:gap-3">
                  <DeclineButton
                    label="Từ Chối"
                    onClick={() => setEditingCategories(false)}
                    className="w-full sm:w-auto px-4 py-2 text-xs"
                  />
                  <ConfirmButton
                    label="Xác Nhận"
                    state={savingCategories ? 'loading' : 'idle'}
                    onClick={handleSaveCategories}
                    className="w-full sm:w-auto px-4 py-2 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Các thanh chọn chi tiết khi chọn "Không thể đăng nhập" */}
          {supportType === 'Không thể đăng nhập' && (
            <div className="rounded-xl border border-amber-400/45 bg-[#071222] p-4 sm:p-5 space-y-4">
              {/* 1. Thanh chọn Loại tài khoản (có thể cuộn) */}
              <div>
                <label
                  htmlFor="support-login-account-type"
                  className="mb-2 block text-sm font-semibold text-slate-200"
                >
                  Loại tài khoản
                </label>
                <select
                  id="support-login-account-type"
                  value={loginAccountType}
                  onChange={(e) => {
                    const nextType = e.target.value as 'gmail' | 'roblox' | '';
                    setLoginAccountType(nextType);
                    setLoginAccountIdentifier('');
                    setErrorMsg(null);
                  }}
                  className="w-full overflow-y-auto rounded-xl border border-slate-700 bg-[#0d1e36] px-4 py-3 text-sm text-white focus:border-amber-400 focus:outline-none"
                >
                  <option value="">-Chọn loại tài khoản-</option>
                  <option value="gmail">Gmail</option>
                  <option value="roblox">Roblox</option>
                </select>
              </div>

              {/* 2. Sau khi chọn loại tài khoản -> thanh nhập thông tin đăng nhập */}
              {loginAccountType && (
                <div>
                  <label
                    htmlFor="support-login-identifier"
                    className="mb-2 block text-sm font-semibold text-slate-200"
                  >
                    Thông tin đăng nhập ({loginAccountType === 'gmail' ? 'Gmail' : 'Roblox'})
                  </label>
                  <input
                    id="support-login-identifier"
                    type={loginAccountType === 'gmail' ? 'email' : 'text'}
                    value={loginAccountIdentifier}
                    onChange={(e) => {
                      setLoginAccountIdentifier(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder={
                      loginAccountType === 'gmail'
                        ? 'Nhập địa chỉ Gmail đăng nhập của bạn...'
                        : 'Nhập tên tài khoản hoặc ID Roblox đăng nhập của bạn...'
                    }
                    className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>
              )}

              {/* 3. Thanh chọn Lý do không thể đăng nhập (có thể cuộn) */}
              <div>
                <label
                  htmlFor="support-login-issue-type"
                  className="mb-2 block text-sm font-semibold text-slate-200"
                >
                  Lý do không thể đăng nhập
                </label>
                <select
                  id="support-login-issue-type"
                  value={loginIssueType}
                  onChange={(e) => {
                    setLoginIssueType(
                      e.target.value as 'Quên mật khẩu' | 'Tài khoản bị hack' | ''
                    );
                    setErrorMsg(null);
                  }}
                  className="w-full overflow-y-auto rounded-xl border border-slate-700 bg-[#0d1e36] px-4 py-3 text-sm text-white focus:border-amber-400 focus:outline-none"
                >
                  <option value="">-Chọn lý do không thể đăng nhập-</option>
                  <option value="Quên mật khẩu">Quên mật khẩu</option>
                  <option value="Tài khoản bị hack">Tài khoản bị hack</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-3.5 py-2.5 text-xs">
                <span className="text-cyan-100">
                  Bạn có thể mở thẳng Trợ Lý AI để trò chuyện &amp; để AI tự thu thập thông tin mà không cần điền hết các ô trên.
                </span>
                <button
                  type="button"
                  onClick={() => void startDedicatedAiRecovery(description.trim())}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-cyan-400/70 bg-cyan-500/20 px-3 py-1.5 font-bold text-cyan-100 hover:bg-cyan-500/30 cursor-pointer shrink-0"
                >
                  <Bot className="h-3.5 w-3.5" />
                  <span>Mở khung chat AI ngay</span>
                </button>
              </div>
            </div>
          )}

          {/* Các trường thông tin thẻ khi chọn "Lỗi nạp thẻ" */}
          {supportType === 'Lỗi nạp thẻ' && (
            <div className="rounded-xl border border-cyan-400/50 bg-[#071222] p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-cyan-300">
                  <CreditCard className="h-4 w-4 shrink-0" />
                  <span>Thông tin thẻ Battle Ultra Sea gặp lỗi (AI kiểm tra trực tiếp)</span>
                </div>
                <span className="text-[11px] text-slate-400">
                  Chỉ hỗ trợ duy nhất thẻ Battle Ultra Sea
                </span>
              </div>

              <div className="rounded-xl border border-red-500/50 bg-red-500/10 px-3.5 py-2.5 text-[11px] font-bold text-red-100 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{BATTLE_CARD_WARNING}</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="support-card-issue-type" className="block text-xs font-semibold text-slate-200">
                    Tình trạng gặp phải
                  </label>
                  <select
                    id="support-card-issue-type"
                    value={cardErrorIssueType}
                    onChange={(e) => setCardErrorIssueType(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] px-3.5 py-2.5 text-sm text-white focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="Nạp báo lỗi / không nhận">Nạp báo lỗi / không nhận</option>
                    <option value="Đã nạp nhưng chưa cộng Linh Thạch">Đã nạp nhưng chưa cộng Linh Thạch</option>
                    <option value="Thẻ báo đã sử dụng">Thẻ báo đã sử dụng</option>
                    <option value="Nghi ngờ nhập sai mệnh giá / ký tự">Nghi ngờ nhập sai mệnh giá / ký tự</option>
                    <option value="Chưa nhận được mail thẻ">Chưa nhận được mail thẻ</option>
                    <option value="Đơn mua QR chờ duyệt lâu">Đơn mua QR chờ duyệt lâu</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="support-card-amount" className="block text-xs font-semibold text-slate-200">
                    Mệnh giá đã chọn
                  </label>
                  <select
                    id="support-card-amount"
                    value={cardErrorAmount}
                    onChange={(e) => setCardErrorAmount(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] px-3.5 py-2.5 text-sm text-white focus:border-cyan-400 focus:outline-none"
                  >
                    {isStrictOwner && (
                      <option value={0}>0 VNĐ (Thẻ Test Owner)</option>
                    )}
                    {BATTLE_CARD_DENOMINATIONS.map((val) => (
                      <option key={val} value={val}>
                        {val.toLocaleString('vi-VN')} VNĐ ({Math.floor(val / 1000)} Linh Thạch)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="support-card-serial" className="font-semibold text-amber-300">
                      Số Seri (14 ký tự chữ &amp; số)
                    </label>
                    <span className={`font-mono text-[11px] font-bold ${cardErrorSerial.length === 14 ? 'text-emerald-300' : 'text-slate-400'}`}>
                      {cardErrorSerial.length}/14
                    </span>
                  </div>
                  <input
                    id="support-card-serial"
                    type="text"
                    maxLength={14}
                    value={cardErrorSerial}
                    onChange={(e) =>
                      setCardErrorSerial(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14))
                    }
                    placeholder="VD: AB12CD34EF56GH"
                    className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="support-card-code" className="font-semibold text-cyan-300">
                      Mã Thẻ (12 ký tự chữ &amp; số)
                    </label>
                    <span className={`font-mono text-[11px] font-bold ${cardErrorCode.length === 12 ? 'text-emerald-300' : 'text-slate-400'}`}>
                      {cardErrorCode.length}/12
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="support-card-code"
                      type={showCardErrorCode ? 'text' : 'password'}
                      maxLength={12}
                      value={cardErrorCode}
                      onChange={(e) =>
                        setCardErrorCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))
                      }
                      placeholder="VD: X9K2M4P7Q1R8"
                      className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] py-2.5 pl-3.5 pr-10 font-mono text-sm uppercase tracking-wider text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCardErrorCode((prev) => !prev)}
                      aria-label={showCardErrorCode ? 'Ẩn mã thẻ' : 'Hiện mã thẻ'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white cursor-pointer"
                    >
                      {showCardErrorCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="support-card-order" className="block text-xs font-semibold text-slate-200">
                  Mã đơn mua thẻ (tùy chọn — VD: BUS-123456)
                </label>
                <input
                  id="support-card-order"
                  type="text"
                  maxLength={16}
                  value={cardErrorOrderCode}
                  onChange={(e) => setCardErrorOrderCode(e.target.value.toUpperCase().replace(/\s+/g, ''))}
                  placeholder="BUS-XXXXXX (nếu có)"
                  className="w-full rounded-xl border border-slate-700 bg-[#0d1e36] px-3.5 py-2.5 font-mono text-sm uppercase text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <p className="text-[11px] text-cyan-200/90">
                * Sau khi nhập mô tả chi tiết và bấm <strong>Xác Nhận</strong>, hệ thống sẽ chuyển sang trang <strong>AI Kiểm Tra Thẻ</strong> để đối chiếu trực tiếp trạng thái thẻ lỗi hoặc đã nạp và hỗ trợ gửi phiếu cho Admin.
              </p>
            </div>
          )}

          {/* 6. Mô tả chi tiết */}
          <div>
            <label
              htmlFor="support-description"
              className="mb-2 block text-sm font-semibold text-slate-200"
            >
              Mô tả chi tiết
            </label>
            <textarea
              id="support-description"
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Mô tả rõ sự cố, thời gian xảy ra hoặc yêu cầu hỗ trợ của bạn..."
              className="w-full rounded-xl border border-slate-700 bg-[#071222] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>

          {/* 7. Bottom Submit Button: Yellow Xác Nhận -> Green Thành Công */}
          <div className="pt-2">
            <ConfirmButton
              type="submit"
              label="Xác Nhận"
              successLabel="Thành Công"
              state={otpSending ? 'loading' : submitState}
              className="w-full py-4 text-base"
            />
          </div>
        </form>
        )}
      </section>

      <HumanVerifyModal
        open={humanVerifyOpen}
        onClose={() => setHumanVerifyOpen(false)}
        onVerified={async (humanToken) => {
          setHumanVerifyOpen(false);
          await requestSupportOtp(humanToken);
        }}
      />
    </div>
  );
}
