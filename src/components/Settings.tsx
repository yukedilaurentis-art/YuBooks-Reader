import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  User,
  Sun,
  Moon,
  Volume2,
  HardDrive,
  Trash2,
  ShieldCheck,
  Mail,
  Check,
  Upload,
  Download,
  Pencil,
  Sparkles,
  ImagePlus,
  LogOut,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Laptop,
  Monitor,
  Droplet,
  Play,
  BookOpen,
  FileText,
  Info,
  X,
  Gauge,
  AudioLines,
  Infinity as InfinityIcon,
  Plus,
  KeyRound,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react';
import { UserProfile, AppSettings, Book } from '../types';
import { ACCENT_COLORS, AVATAR_TEMPLATES } from '../mockData';
import { useAuth } from '../contexts/AuthContext';
import {
  useAudioPlayerActions,
  useAudioPlayerState,
} from '../contexts/AudioPlayerContext';
import { isCapacitorNative, normalizeToEdgeVoiceUri } from '../utils/ttsUtils';
import { sendFeedbackDirect } from '../utils/nativeApiFallback';
import { getAudioCacheSizeBytes } from '../utils/audioCacheDb';
import { YUBOOKS_BRAND_ICON } from '../assets/logo';
import { APP_VERSION } from '../constants/version';
import TelegramConnectSection from './TelegramConnectSection';

type SettingsPage =
  | 'index'
  | 'account'
  | 'email-password'
  | 'appearance'
  | 'tts'
  | 'pronunciation'
  | 'backup'
  | 'about'
  | 'privacy'
  | 'terms';

interface SettingsProps {
  userProfile: UserProfile;
  onUpdateProfile: (name: string, avatar: string) => void;
  settings: AppSettings;
  onUpdateSettings: (updater: AppSettings | ((prev: AppSettings) => AppSettings)) => void;
  books: Book[];
  onRestoreBackup: (books: Book[]) => void;
  onClearCache: () => void | Promise<void>;
  accentColor: string;
}

const UI_SCALE_OPTIONS = [
  { label: 'Compacto', value: 0.92 },
  { label: 'Padrão', value: 1.0 },
  { label: 'Grande', value: 1.08 },
  { label: 'Extra', value: 1.14 },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getScaleLabel(multiplier?: number): string {
  const val = multiplier ?? 1.0;
  let closest = UI_SCALE_OPTIONS[1];
  let bestDiff = Math.abs(val - closest.value);
  for (const opt of UI_SCALE_OPTIONS) {
    const diff = Math.abs(val - opt.value);
    if (diff < bestDiff) {
      closest = opt;
      bestDiff = diff;
    }
  }
  return closest.label;
}

function GoogleIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function IconBadge({
  children,
  tint,
}: {
  children: React.ReactNode;
  tint: string;
}) {
  return (
    <div
      className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 border border-black/[0.06] dark:border-white/[0.08]"
      style={{
        backgroundColor: `${tint}18`,
        color: tint,
      }}
    >
      {children}
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  accentColor,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  accentColor: string;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className="w-12 h-7 rounded-full transition-colors duration-200 relative flex-shrink-0 focus:outline-none border border-black/[0.08] dark:border-white/[0.12]"
      style={{
        backgroundColor: checked ? accentColor : 'rgba(128, 128, 128, 0.24)',
      }}
    >
      <span
        className={`block w-5 h-5 bg-white rounded-full shadow-sm absolute top-[3px] transition-transform duration-200 ${
          checked ? 'translate-x-[23px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

function SubPageHeader({
  title,
  onBack,
}: {
  title: string;
  onBack: () => void;
}) {
  return (
    <div className="relative flex items-center justify-center min-h-[44px] mb-5">
      <button
        type="button"
        onClick={onBack}
        aria-label="Voltar"
        className="absolute left-0 w-9 h-9 rounded-full liquid-glass-btn flex items-center justify-center text-gray-800 dark:text-white hover:bg-black/10 dark:hover:bg-white/15 transition"
      >
        <ChevronLeft className="w-5 h-5" strokeWidth={2} />
      </button>
      <h1 className="font-display font-semibold text-base text-gray-900 dark:text-white tracking-tight truncate max-w-[70%]">
        {title}
      </h1>
    </div>
  );
}

const Settings = React.memo(function Settings({
  userProfile,
  onUpdateProfile,
  settings,
  onUpdateSettings,
  books,
  onRestoreBackup,
  onClearCache,
  accentColor,
}: SettingsProps) {
  const {
    user,
    isSigningIn,
    authError,
    hasPasswordProvider,
    hasGoogleProvider,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    setPasswordForAccount,
    changeAccountPassword,
    changeAccountEmail,
    sendPasswordReset,
    resendEmailVerification,
    refreshUser,
    signOutUser,
  } = useAuth();
  const audioState = useAudioPlayerState();
  const audioActions = useAudioPlayerActions();
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isNative = isCapacitorNative();

  const [page, setPage] = useState<SettingsPage>('index');
  const [legalBackPage, setLegalBackPage] = useState<SettingsPage>('about');

  // Profile editing states
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [profileName, setProfileName] = useState(userProfile.name);
  const [profileAvatar, setProfileAvatar] = useState(userProfile.avatar);

  // Confirmations & inline banners (no window.alert / window.confirm)
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheSizeLabel, setCacheSizeLabel] = useState<string>('Calculando...');
  const [statusNotice, setStatusNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Appearance sub-state
  const [showScaleOptions, setShowScaleOptions] = useState(false);

  // Feedback modal states
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackSending, setFeedbackSending] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Pronunciation dictionary states
  const [newOrigWord, setNewOrigWord] = useState('');
  const [newReplWord, setNewReplWord] = useState('');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingRuleOrig, setEditingRuleOrig] = useState('');
  const [editingRuleRepl, setEditingRuleRepl] = useState('');

  // E-mail e senha states (real Firebase Auth, never stores local passwords)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailConfirmPassword, setEmailConfirmPassword] = useState('');
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [emailAuthBusy, setEmailAuthBusy] = useState(false);
  const [emailAuthFeedback, setEmailAuthFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showEmailForm, setShowEmailForm] = useState(false);

  const effectiveVoiceUri = normalizeToEdgeVoiceUri(audioState.selectedVoiceUri);

  useEffect(() => {
    if (!isEditingProfile) {
      setProfileName(userProfile.name);
      setProfileAvatar(userProfile.avatar);
    }
  }, [userProfile.name, userProfile.avatar, isEditingProfile]);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setStatusNotice({ type, text });
    window.setTimeout(() => {
      setStatusNotice((prev) => (prev && prev.text === text ? null : prev));
    }, 3200);
  }, []);

  const refreshCacheSize = useCallback(async () => {
    try {
      const audioBytes = await getAudioCacheSizeBytes();
      if (audioBytes > 0) {
        setCacheSizeLabel(formatBytes(audioBytes));
        return;
      }
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        const estimate = await navigator.storage.estimate();
        const usage = estimate.usage || 0;
        setCacheSizeLabel(usage > 0 ? formatBytes(usage) : '0 KB');
      } else {
        setCacheSizeLabel('0 KB');
      }
    } catch {
      setCacheSizeLabel('0 KB');
    }
  }, []);

  useEffect(() => {
    if (page === 'backup') {
      void refreshCacheSize();
    }
  }, [page, refreshCacheSize]);

  useEffect(() => {
    const handleScrollTop = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: string }>;
      if (customEvent.detail?.tab === 'settings') {
        scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('yubooks:scroll-top', handleScrollTop);
    return () => window.removeEventListener('yubooks:scroll-top', handleScrollTop);
  }, []);

  const navigateTo = useCallback((nextPage: SettingsPage) => {
    if (nextPage === 'privacy' || nextPage === 'terms') {
      setLegalBackPage((prev) => (page === 'account' || page === 'about' ? page : prev));
    }
    setPage(nextPage);
    setConfirmSignOut(false);
    setConfirmClearCache(false);
    setShowScaleOptions(false);
    setEditingRuleId(null);
    setEmailAuthFeedback(null);
    setCurrentPasswordInput('');
    setNewPasswordInput('');
    setConfirmPasswordInput('');
    setEmailConfirmPassword('');
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [page]);

  const handleEmailSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || !passwordInput) {
      setEmailAuthFeedback({ type: 'error', text: 'Preencha e-mail e senha.' });
      return;
    }
    setEmailAuthBusy(true);
    setEmailAuthFeedback(null);
    const result =
      authMode === 'login'
        ? await signInWithEmail(emailInput, passwordInput)
        : await registerWithEmail(emailInput, passwordInput);
    setEmailAuthBusy(false);
    if (result.ok) {
      setPasswordInput('');
      setEmailAuthFeedback({ type: 'success', text: result.message || 'Pronto!' });
    } else {
      setEmailAuthFeedback({ type: 'error', text: result.error || 'Erro ao autenticar.' });
    }
  };

  const handleSavePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPasswordInput.length < 6) {
      setEmailAuthFeedback({ type: 'error', text: 'A nova senha deve ter pelo menos 6 caracteres.' });
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setEmailAuthFeedback({ type: 'error', text: 'As senhas não coincidem.' });
      return;
    }
    if (hasPasswordProvider && !currentPasswordInput) {
      setEmailAuthFeedback({ type: 'error', text: 'Informe sua senha atual para alterá-la.' });
      return;
    }
    setEmailAuthBusy(true);
    setEmailAuthFeedback(null);
    const result = hasPasswordProvider
      ? await changeAccountPassword(currentPasswordInput, newPasswordInput)
      : await setPasswordForAccount(newPasswordInput);
    setEmailAuthBusy(false);
    if (result.ok) {
      setCurrentPasswordInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      setEmailAuthFeedback({ type: 'success', text: result.message || 'Senha salva.' });
    } else {
      setEmailAuthFeedback({ type: 'error', text: result.error || 'Não foi possível salvar a senha.' });
    }
  };

  const handleChangeEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = newEmailInput.trim();
    if (!target || !target.includes('@')) {
      setEmailAuthFeedback({ type: 'error', text: 'Informe um novo e-mail válido.' });
      return;
    }
    if (hasPasswordProvider && !emailConfirmPassword) {
      setEmailAuthFeedback({ type: 'error', text: 'Informe sua senha atual para alterar o e-mail.' });
      return;
    }
    setEmailAuthBusy(true);
    setEmailAuthFeedback(null);
    const result = await changeAccountEmail(target, emailConfirmPassword || undefined);
    setEmailAuthBusy(false);
    if (result.ok) {
      setNewEmailInput('');
      setEmailConfirmPassword('');
      setShowEmailForm(false);
      setEmailAuthFeedback({ type: 'success', text: result.message || 'Confirmação enviada.' });
    } else {
      setEmailAuthFeedback({ type: 'error', text: result.error || 'Não foi possível alterar o e-mail.' });
    }
  };

  const handleForgotPassword = async (targetEmail: string) => {
    setEmailAuthBusy(true);
    setEmailAuthFeedback(null);
    const result = await sendPasswordReset(targetEmail);
    setEmailAuthBusy(false);
    setEmailAuthFeedback(
      result.ok
        ? { type: 'success', text: result.message || 'E-mail enviado.' }
        : { type: 'error', text: result.error || 'Erro ao enviar e-mail.' }
    );
  };

  const handleSaveProfile = () => {
    const trimmed = profileName.trim();
    if (!trimmed) return;
    onUpdateProfile(trimmed, profileAvatar);
    setIsEditingProfile(false);
    showNotice('success', 'Perfil atualizado.');
  };

  const handleSettingsAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const size = Math.min(img.width, img.height);
        canvas.width = 250;
        canvas.height = 250;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const offsetX = (img.width - size) / 2;
          const offsetY = (img.height - size) / 2;
          ctx.drawImage(img, offsetX, offsetY, size, size, 0, 0, 250, 250);
          const croppedBase64 = canvas.toDataURL('image/jpeg', 0.85);
          setProfileAvatar(croppedBase64);
          if (!isEditingProfile) {
            onUpdateProfile(userProfile.name, croppedBase64);
            showNotice('success', 'Foto de perfil atualizada.');
          }
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleAddPronunciation = () => {
    const orig = newOrigWord.trim();
    const repl = newReplWord.trim();
    if (!orig || !repl) return;
    const newRule = {
      id: Math.random().toString(36).slice(2, 11),
      original: orig,
      replaced: repl,
    };
    onUpdateSettings((prev) => ({
      ...prev,
      pronunciations: [...(prev.pronunciations || []), newRule],
    }));
    setNewOrigWord('');
    setNewReplWord('');
  };

  const handleStartEditRule = (rule: { id: string; original: string; replaced: string }) => {
    setEditingRuleId(rule.id);
    setEditingRuleOrig(rule.original);
    setEditingRuleRepl(rule.replaced);
  };

  const handleSaveEditRule = () => {
    if (!editingRuleId) return;
    const orig = editingRuleOrig.trim();
    const repl = editingRuleRepl.trim();
    if (!orig || !repl) return;
    onUpdateSettings((prev) => ({
      ...prev,
      pronunciations: (prev.pronunciations || []).map((rule) =>
        rule.id === editingRuleId ? { ...rule, original: orig, replaced: repl } : rule
      ),
    }));
    setEditingRuleId(null);
    setEditingRuleOrig('');
    setEditingRuleRepl('');
  };

  const handleRemovePronunciation = (id: string) => {
    onUpdateSettings((prev) => ({
      ...prev,
      pronunciations: (prev.pronunciations || []).filter((rule) => rule.id !== id),
    }));
    if (editingRuleId === id) {
      setEditingRuleId(null);
    }
  };

  const handleExportBackup = () => {
    const backupData = {
      books,
      userProfile,
      settings,
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
    };
    const dataStr =
      'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(backupData, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute(
      'download',
      `YuBooks_Backup_${new Date().toISOString().split('T')[0]}.json`
    );
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    showNotice('success', 'Backup exportado com sucesso.');
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (parsed && Array.isArray(parsed.books)) {
          onRestoreBackup(parsed.books);
          if (parsed.userProfile) {
            onUpdateProfile(parsed.userProfile.name, parsed.userProfile.avatar);
          }
          if (parsed.settings) {
            onUpdateSettings(parsed.settings);
          }
          showNotice('success', 'Backup restaurado com sucesso.');
        } else {
          showNotice('error', 'Arquivo inválido. Selecione um backup do YuBooks.');
        }
      } catch {
        showNotice('error', 'Falha ao ler o arquivo de backup.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConfirmClearCache = async () => {
    setClearingCache(true);
    try {
      await onClearCache();
      setConfirmClearCache(false);
      await refreshCacheSize();
      showNotice('success', 'Cache de leitura limpo sem apagar seus livros.');
    } catch {
      showNotice('error', 'Não foi possível limpar o cache agora.');
    } finally {
      setClearingCache(false);
    }
  };

  const clampedSpeed = Math.max(0.5, Math.min(2.0, settings.defaultSpeechSpeed ?? 1.0));
  const clampedPitch = Math.max(0.5, Math.min(2.0, settings.defaultSpeechPitch ?? 1.0));
  const speedPercent = ((clampedSpeed - 0.5) / 1.5) * 100;
  const pitchPercent = ((clampedPitch - 0.5) / 1.5) * 100;

  const isPreviewDark =
    settings.theme === 'dark' ||
    settings.theme === 'oled' ||
    (settings.theme === 'auto' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isPreviewOled = settings.theme === 'oled';

  return (
    <div
      ref={scrollRef}
      className="w-full flex-1 overflow-y-auto native-scroll no-scrollbar pb-[calc(var(--nav-height,60px)+var(--miniplayer-offset,0px)+48px+env(safe-area-inset-bottom))] pt-[calc(0.9rem+env(safe-area-inset-top))] px-5 max-w-lg mx-auto select-none"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleSettingsAvatarChange}
      />

      {/* Transient inline status banner */}
      {statusNotice && (
        <div
          className={`mb-4 px-3.5 py-2.5 rounded-2xl text-xs font-medium flex items-center justify-between gap-2 animate-settings-enter border ${
            statusNotice.type === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-500/12 border-red-500/25 text-red-700 dark:text-red-300'
          }`}
        >
          <span className="truncate">{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="opacity-70 hover:opacity-100 flex-shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ========================================= */}
      {/* 1. MAIN INDEX: CONFIGURAÇÕES              */}
      {/* ========================================= */}
      {page === 'index' && (
        <div className="animate-settings-enter">
          {/* Brand Header */}
          <div className="flex flex-col items-center text-center pt-1 pb-6">
            <img
              src={YUBOOKS_BRAND_ICON}
              alt="YuBooks Reader"
              className="w-10 h-10 object-contain mb-2 select-none pointer-events-none drop-shadow-sm"
            />
            <div className="font-display text-xl tracking-tight leading-tight">
              <span className="font-bold text-gray-900 dark:text-white">YuBooks</span>{' '}
              <span className="font-light text-gray-600 dark:text-white/80">Reader</span>
            </div>
            <p className="text-[11px] tracking-[0.28em] uppercase text-gray-500 dark:text-white/45 mt-1 font-medium">
              Configurações
            </p>
          </div>

          {/* Compact Profile Summary Row (NO giant card / NO giant buttons) */}
          <div className="flex items-center gap-3.5 pb-6 border-b border-black/[0.07] dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="relative w-16 h-16 rounded-full flex-shrink-0 p-[2px] active:scale-95 transition"
              style={{
                background: `linear-gradient(135deg, ${accentColor}, ${accentColor}55)`,
                boxShadow: `0 0 18px ${accentColor}28`,
              }}
              title="Alterar foto de perfil"
            >
              <img
                src={userProfile.avatar}
                alt={userProfile.name}
                className="w-full h-full rounded-full object-cover bg-black/10 dark:bg-black/40"
                referrerPolicy="no-referrer"
              />
            </button>

            <div className="flex-1 min-w-0">
              <h2 className="font-display font-semibold text-lg text-gray-900 dark:text-white truncate leading-tight">
                {userProfile.name}
              </h2>
              <p className="text-xs text-gray-500 dark:text-white/55 truncate mt-0.5">
                {user?.email ? user.email : 'Entrar para sincronizar'}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsEditingProfile(true);
                  navigateTo('account');
                }}
                aria-label="Editar perfil"
                className="w-9 h-9 rounded-full liquid-glass-btn flex items-center justify-center text-gray-700 dark:text-white/85 hover:text-gray-950 dark:hover:text-white"
                title="Editar perfil"
              >
                <Pencil className="w-4 h-4" strokeWidth={1.85} />
              </button>
              <button
                type="button"
                onClick={() => navigateTo('account')}
                aria-label="Configurações da conta"
                className="w-9 h-9 rounded-full liquid-glass-btn flex items-center justify-center text-gray-700 dark:text-white/85 hover:text-gray-950 dark:hover:text-white"
                title="Conta"
              >
                <User className="w-4 h-4" strokeWidth={1.85} />
              </button>
            </div>
          </div>

          {/* Clean Hairline-Divider Category List */}
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
            {[
              {
                id: 'account' as const,
                title: 'Conta',
                desc: 'E-mail, Google, Telegram e sincronização',
                tint: '#60a5fa',
                icon: User,
              },
              {
                id: 'appearance' as const,
                title: 'Aparência',
                desc: 'Tema, cores de destaque e visual',
                tint: accentColor,
                icon: Sun,
              },
              {
                id: 'tts' as const,
                title: 'Leitura em Voz Alta (TTS)',
                desc: 'Voz, velocidade, tom e leitura infinita',
                tint: '#a78bfa',
                icon: Volume2,
              },
              {
                id: 'pronunciation' as const,
                title: 'Dicionário de Pronúncia',
                desc: 'Regras de pronúncia e substituições',
                tint: '#818cf8',
                icon: Pencil,
              },
              {
                id: 'backup' as const,
                title: 'Backup e Armazenamento',
                desc: 'Exportar dados, importar backup e cache',
                tint: '#38bdf8',
                icon: HardDrive,
              },
              {
                id: 'about' as const,
                title: 'Sobre e Legal',
                desc: 'Versão, privacidade e feedback',
                tint: '#34d399',
                icon: ShieldCheck,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
                >
                  <IconBadge tint={item.tint}>
                    <Icon className="w-[18px] h-[18px]" strokeWidth={1.85} />
                  </IconBadge>
                  <div className="flex-1 min-w-0">
                    <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                      {item.title}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                      {item.desc}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 2. CONTA                                  */}
      {/* ========================================= */}
      {page === 'account' && (
        <div className="animate-settings-enter">
          <SubPageHeader
            title="Conta"
            onBack={() => {
              setIsEditingProfile(false);
              navigateTo('index');
            }}
          />

          {/* Account Profile Row */}
          <div className="flex items-center gap-3.5 pb-5 border-b border-black/[0.07] dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="relative w-16 h-16 rounded-full flex-shrink-0 p-[2px] active:scale-95 transition"
              style={{
                background: `linear-gradient(135deg, ${accentColor}, ${accentColor}55)`,
                boxShadow: `0 0 18px ${accentColor}25`,
              }}
              title="Alterar foto"
            >
              <img
                src={isEditingProfile ? profileAvatar : userProfile.avatar}
                alt={userProfile.name}
                className="w-full h-full rounded-full object-cover bg-black/10 dark:bg-black/40"
                referrerPolicy="no-referrer"
              />
            </button>

            <div className="flex-1 min-w-0">
              <h2 className="font-display font-semibold text-lg text-gray-900 dark:text-white truncate leading-tight">
                {userProfile.name}
              </h2>
              <p className="text-xs text-gray-500 dark:text-white/55 truncate mt-0.5">
                {user?.email ? user.email : 'Não conectado'}
              </p>
            </div>

            {!isEditingProfile && (
              <button
                type="button"
                onClick={() => setIsEditingProfile(true)}
                className="flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-white/75 hover:text-gray-950 dark:hover:text-white transition px-2 py-1.5 rounded-lg flex-shrink-0"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Editar perfil</span>
              </button>
            )}
          </div>

          {/* Inline Profile Editor */}
          {isEditingProfile && (
            <div className="py-4 border-b border-black/[0.07] dark:border-white/[0.08] flex flex-col gap-3.5 animate-settings-enter">
              <div>
                <label className="text-[11px] text-gray-500 dark:text-white/50 block mb-1.5">
                  Nome de exibição
                </label>
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  maxLength={60}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white focus:outline-none focus:border-current"
                  style={{ caretColor: accentColor }}
                />
              </div>

              <div>
                <span className="text-[11px] text-gray-500 dark:text-white/50 block mb-2">
                  Avatar
                </span>
                <div className="flex flex-wrap items-center gap-2.5">
                  {AVATAR_TEMPLATES.map((av, i) => {
                    const selected = profileAvatar === av;
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setProfileAvatar(av)}
                        className={`w-9 h-9 rounded-full overflow-hidden transition ${
                          selected ? 'scale-105 ring-2 ring-offset-2 ring-offset-white dark:ring-offset-black' : 'opacity-80 hover:opacity-100'
                        }`}
                        style={selected ? { boxShadow: `0 0 0 2px ${accentColor}` } : undefined}
                      >
                        <img src={av} alt="Avatar" className="w-full h-full object-cover" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-9 px-3 rounded-full liquid-glass-btn text-xs font-medium text-gray-800 dark:text-white flex items-center gap-1.5"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>Galeria</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setProfileName(userProfile.name);
                    setProfileAvatar(userProfile.avatar);
                    setIsEditingProfile(false);
                  }}
                  className="px-3.5 py-2 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleSaveProfile}
                  className="px-4 py-2 rounded-full text-xs font-semibold text-white transition active:scale-95"
                  style={{ backgroundColor: accentColor }}
                >
                  Salvar
                </button>
              </div>
            </div>
          )}

          {/* Account Rows */}
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
            {!isNative && (
              <div className="py-4 flex items-center gap-3.5">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08]">
                  <GoogleIcon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                    Conta conectada
                  </p>
                  <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5 flex items-center gap-1.5">
                    {user && hasGoogleProvider ? (
                      <>
                        <span>Google</span>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />
                        <span className="text-emerald-600 dark:text-emerald-400">Conectada</span>
                      </>
                    ) : user ? (
                      <span>Conta conectada por e-mail</span>
                    ) : (
                      <span>Nenhuma conta Google vinculada</span>
                    )}
                  </p>
                </div>
                {!user && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={signInWithGoogle}
                    className="px-3.5 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-900 dark:text-white flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {isSigningIn && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Entrar</span>
                  </button>
                )}
              </div>
            )}

            <TelegramConnectSection accentColor={accentColor} />

            <button
              type="button"
              onClick={() => navigateTo('email-password')}
              className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
            >
              <IconBadge tint="#38bdf8">
                <KeyRound className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  E-mail e senha
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  {user
                    ? hasPasswordProvider
                      ? 'Alterar e-mail ou senha'
                      : 'Definir senha para esta conta'
                    : 'Entrar ou criar conta com e-mail'}
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
            </button>

            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#a78bfa">
                <Cloud className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Sincronização
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  {user ? (user.emailVerified ? 'Sincronização em nuvem ativa' : 'Confirme seu e-mail para sincronizar') : 'Entre na sua conta para sincronizar'}
                </p>
              </div>
              <span className="text-[11px] font-medium text-gray-500 dark:text-white/45 flex-shrink-0">
                {user ? (user.emailVerified ? 'Ativa' : 'Pendente') : 'Inativa'}
              </span>
            </div>

            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#60a5fa">
                <Laptop className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Sessão
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  {isNative ? 'Aplicativo iOS / Android' : 'Sessão ativa neste navegador'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => navigateTo('privacy')}
              className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
            >
              <IconBadge tint="#34d399">
                <ShieldCheck className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Privacidade da conta
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Dados, permissões e armazenamento
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
            </button>
          </div>

          {authError && (
            <p className="mt-3 text-xs text-red-500 dark:text-red-400 text-center">{authError}</p>
          )}

          {/* Discrete Sign Out at Bottom */}
          {user && (
            <div className="mt-10 flex flex-col items-center">
              {!confirmSignOut ? (
                <button
                  type="button"
                  onClick={() => setConfirmSignOut(true)}
                  className="flex items-center gap-2 text-xs font-medium text-gray-500 dark:text-white/60 hover:text-red-500 dark:hover:text-red-400 transition px-4 py-2 rounded-full"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sair</span>
                </button>
              ) : (
                <div className="flex items-center gap-2.5 animate-settings-enter">
                  <button
                    type="button"
                    onClick={() => setConfirmSignOut(false)}
                    className="px-4 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmSignOut(false);
                      void signOutUser();
                    }}
                    className="px-4 py-1.5 rounded-full text-xs font-semibold text-white bg-red-500/90 hover:bg-red-500 transition"
                  >
                    Confirmar saída
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================= */}
      {/* 2.5 E-MAIL E SENHA                        */}
      {/* ========================================= */}
      {page === 'email-password' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="E-mail e senha" onBack={() => navigateTo('account')} />

          {emailAuthFeedback && (
            <div
              className={`mb-5 px-3.5 py-2.5 rounded-2xl text-xs leading-relaxed border ${
                emailAuthFeedback.type === 'success'
                  ? 'bg-emerald-500/12 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/12 border-red-500/25 text-red-700 dark:text-red-300'
              }`}
            >
              {emailAuthFeedback.text}
            </div>
          )}

          {!user ? (
            <div className="flex flex-col gap-5">
              {/* Segmented mode switch */}
              <div className="grid grid-cols-2 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setEmailAuthFeedback(null);
                  }}
                  className={`py-2 rounded-xl text-xs font-semibold transition ${
                    authMode === 'login'
                      ? 'bg-white dark:bg-white/15 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-500 dark:text-white/55'
                  }`}
                >
                  Entrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setEmailAuthFeedback(null);
                  }}
                  className={`py-2 rounded-xl text-xs font-semibold transition ${
                    authMode === 'register'
                      ? 'bg-white dark:bg-white/15 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-500 dark:text-white/55'
                  }`}
                >
                  Criar conta
                </button>
              </div>

              <form onSubmit={handleEmailSignInSubmit} className="flex flex-col gap-3.5">
                <div>
                  <label className="text-[11px] text-gray-500 dark:text-white/55 block mb-1.5">
                    E-mail
                  </label>
                  <input
                    type="email"
                    autoComplete="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="voce@exemplo.com"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-gray-500 dark:text-white/55 block mb-1.5">
                    Senha
                  </label>
                  <div className="relative">
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder={authMode === 'login' ? 'Sua senha' : 'Mínimo de 6 caracteres'}
                      className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPasswords((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-white/45 hover:text-gray-700 dark:hover:text-white"
                      aria-label={showPasswords ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPasswords ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={emailAuthBusy}
                  className="w-full py-2.5 rounded-full text-sm font-semibold text-white flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-60 mt-1"
                  style={{ backgroundColor: accentColor }}
                >
                  {emailAuthBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{authMode === 'login' ? 'Entrar com e-mail' : 'Criar conta'}</span>
                </button>
              </form>

              {authMode === 'login' && (
                <button
                  type="button"
                  disabled={emailAuthBusy}
                  onClick={() => void handleForgotPassword(emailInput)}
                  className="text-xs font-medium text-gray-500 dark:text-white/60 hover:text-gray-900 dark:hover:text-white transition mx-auto disabled:opacity-50"
                >
                  Esqueci minha senha
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
              {/* E-mail Section */}
              <div className="pb-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs uppercase tracking-wider font-mono text-gray-500 dark:text-white/45">
                      E-mail da conta
                    </p>
                    <p className="text-[15px] font-medium text-gray-900 dark:text-white truncate mt-1">
                      {user.email || 'Nenhum e-mail definido'}
                    </p>
                    <p className="text-xs mt-1 flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          user.emailVerified ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                      />
                      <span
                        className={
                          user.emailVerified
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {user.emailVerified ? 'Verificado' : 'Aguardando verificação'}
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowEmailForm((v) => !v)}
                    className="px-3 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-900 dark:text-white flex-shrink-0"
                  >
                    {user.email ? 'Alterar e-mail' : 'Definir e-mail'}
                  </button>
                </div>

                {!user.emailVerified && (
                  <div className="flex items-center gap-2 mt-3 flex-wrap">
                    <button
                      type="button"
                      disabled={emailAuthBusy}
                      onClick={async () => {
                        setEmailAuthBusy(true);
                        const res = await resendEmailVerification();
                        setEmailAuthBusy(false);
                        setEmailAuthFeedback(
                          res.ok
                            ? { type: 'success', text: res.message || 'E-mail reenviado.' }
                            : { type: 'error', text: res.error || 'Erro ao reenviar.' }
                        );
                      }}
                      className="px-3 py-1.5 rounded-full liquid-glass-btn text-[11px] font-medium text-gray-800 dark:text-white/90 disabled:opacity-50"
                    >
                      Reenviar verificação
                    </button>
                    <button
                      type="button"
                      disabled={emailAuthBusy}
                      onClick={async () => {
                        setEmailAuthBusy(true);
                        const res = await refreshUser();
                        setEmailAuthBusy(false);
                        setEmailAuthFeedback(
                          res.ok
                            ? { type: 'success', text: res.message || 'Status atualizado.' }
                            : { type: 'error', text: res.error || 'Erro ao atualizar.' }
                        );
                      }}
                      className="px-3 py-1.5 rounded-full liquid-glass-btn text-[11px] font-medium text-gray-800 dark:text-white/90 flex items-center gap-1 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Já verifiquei</span>
                    </button>
                  </div>
                )}

                {showEmailForm && (
                  <form onSubmit={handleChangeEmailSubmit} className="mt-4 flex flex-col gap-3 animate-settings-enter">
                    <input
                      type="email"
                      autoComplete="email"
                      value={newEmailInput}
                      onChange={(e) => setNewEmailInput(e.target.value)}
                      placeholder="Novo endereço de e-mail"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                    />
                    {hasPasswordProvider && (
                      <input
                        type={showPasswords ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={emailConfirmPassword}
                        onChange={(e) => setEmailConfirmPassword(e.target.value)}
                        placeholder="Senha atual para confirmar"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                      />
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowEmailForm(false);
                          setNewEmailInput('');
                          setEmailConfirmPassword('');
                        }}
                        className="px-3.5 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={emailAuthBusy}
                        className="px-4 py-1.5 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-50"
                        style={{ backgroundColor: accentColor }}
                      >
                        {emailAuthBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>Enviar confirmação</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Password Section */}
              <div className="pt-5">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-xs uppercase tracking-wider font-mono text-gray-500 dark:text-white/45">
                    {hasPasswordProvider ? 'Alterar senha' : 'Definir senha'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((v) => !v)}
                    className="text-[11px] text-gray-500 dark:text-white/55 hover:text-gray-900 dark:hover:text-white flex items-center gap-1"
                  >
                    {showPasswords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showPasswords ? 'Ocultar' : 'Mostrar'}</span>
                  </button>
                </div>
                <p className="text-xs text-gray-500 dark:text-white/55 mb-4 leading-relaxed">
                  {hasPasswordProvider
                    ? 'Sua conta já possui senha configurada. Informe sua senha atual para defini-la novamente.'
                    : 'Vincule uma senha à sua conta Google atual para também entrar com e-mail e senha sem criar outra conta.'}
                </p>

                <form onSubmit={handleSavePasswordSubmit} className="flex flex-col gap-3">
                  {hasPasswordProvider && (
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={currentPasswordInput}
                      onChange={(e) => setCurrentPasswordInput(e.target.value)}
                      placeholder="Senha atual"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                    />
                  )}
                  <input
                    type={showPasswords ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPasswordInput}
                    onChange={(e) => setNewPasswordInput(e.target.value)}
                    placeholder="Nova senha (mín. 6 caracteres)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                  />
                  <input
                    type={showPasswords ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="Confirmar nova senha"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] text-base text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none"
                  />

                  <button
                    type="submit"
                    disabled={emailAuthBusy}
                    className="w-full py-2.5 rounded-full text-sm font-semibold text-white flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-60 mt-1"
                    style={{ backgroundColor: accentColor }}
                  >
                    {emailAuthBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{hasPasswordProvider ? 'Alterar senha' : 'Definir senha'}</span>
                  </button>
                </form>

                {hasPasswordProvider && user.email && (
                  <button
                    type="button"
                    disabled={emailAuthBusy}
                    onClick={() => void handleForgotPassword(user.email!)}
                    className="mt-4 text-xs font-medium text-gray-500 dark:text-white/60 hover:text-gray-900 dark:hover:text-white transition block mx-auto disabled:opacity-50"
                  >
                    Esqueci minha senha
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================= */}
      {/* 3. APARÊNCIA                              */}
      {/* ========================================= */}
      {page === 'appearance' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Aparência" onBack={() => navigateTo('index')} />

          {/* Compact Live Theme Preview Card */}
          <div className="flex justify-center mb-7">
            <div
              className="relative w-52 h-28 rounded-2xl overflow-hidden border p-4 flex flex-col justify-between transition-colors duration-300"
              style={{
                backgroundColor: isPreviewOled ? '#030308' : isPreviewDark ? '#000000' : '#f8fafc',
                borderColor: isPreviewDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.1)',
              }}
            >
              {isPreviewOled && (
                <>
                  <div
                    className="absolute -top-10 -right-10 w-32 h-32 rounded-full blur-xl pointer-events-none opacity-80"
                    style={{
                      background: `radial-gradient(circle, ${accentColor}88 0%, transparent 70%)`,
                    }}
                  />
                  <div
                    className="absolute -bottom-10 -right-6 w-28 h-24 rounded-full blur-xl pointer-events-none opacity-65"
                    style={{
                      background: `radial-gradient(circle, ${accentColor}66 0%, transparent 70%)`,
                    }}
                  />
                </>
              )}

              <div className="relative z-10 flex flex-col items-center gap-1 pt-0.5">
                <BookOpen
                  className="w-5 h-5"
                  style={{ color: accentColor }}
                  strokeWidth={1.9}
                />
                <span
                  className={`font-display text-xs tracking-tight ${
                    isPreviewDark ? 'text-white' : 'text-gray-900'
                  }`}
                >
                  <span className="font-semibold">YuBooks</span>{' '}
                  <span className="font-light opacity-75">Reader</span>
                </span>
              </div>

              <div className="relative z-10 flex flex-col gap-1.5">
                <div
                  className="h-1.5 rounded-full w-3/4"
                  style={{
                    backgroundColor: isPreviewDark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.14)',
                  }}
                />
                <div
                  className="h-1.5 rounded-full w-1/2"
                  style={{
                    backgroundColor: `${accentColor}aa`,
                  }}
                />
              </div>
            </div>
          </div>

          {/* Theme Selector */}
          <div className="pb-6 border-b border-black/[0.06] dark:border-white/[0.07]">
            <div className="flex items-center gap-3.5 mb-3.5">
              <IconBadge tint={accentColor}>
                <Sun className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div>
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Tema
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                  Escolha o modo de aparência do app
                </p>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1 p-1 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08]">
              {[
                { id: 'light' as const, label: 'Claro', icon: Sun },
                { id: 'dark' as const, label: 'Escuro', icon: Moon },
                { id: 'auto' as const, label: 'Auto', icon: Monitor },
                { id: 'oled' as const, label: 'OLED Pro', icon: Sparkles },
              ].map((th) => {
                const IconComp = th.icon;
                const active = settings.theme === th.id;
                return (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => onUpdateSettings((prev) => ({ ...prev, theme: th.id }))}
                    className={`flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl text-[11px] font-medium transition-all ${
                      active
                        ? 'text-gray-950 dark:text-white shadow-sm'
                        : 'text-gray-500 dark:text-white/50 hover:text-gray-800 dark:hover:text-white/80'
                    }`}
                    style={
                      active
                        ? {
                            backgroundColor: `${accentColor}28`,
                            boxShadow: `inset 0 0 0 1px ${accentColor}55`,
                          }
                        : undefined
                    }
                  >
                    <IconComp className="w-3.5 h-3.5" strokeWidth={active ? 2.2 : 1.75} />
                    <span className="truncate leading-none">{th.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Accent Color Circles */}
          <div className="py-5 border-b border-black/[0.06] dark:border-white/[0.07]">
            <div className="flex items-center gap-3.5 mb-4">
              <IconBadge tint={accentColor}>
                <Droplet className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div>
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Cor de destaque
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                  Personalize ícones, realces e controles
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between px-2">
              {ACCENT_COLORS.map((color) => {
                const isSelected = settings.accentColor === color.value;
                return (
                  <button
                    key={color.name}
                    type="button"
                    aria-label={color.name}
                    onClick={() => onUpdateSettings((prev) => ({ ...prev, accentColor: color.value }))}
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-transform active:scale-95 ${
                      isSelected ? 'scale-105' : 'opacity-85 hover:opacity-100'
                    }`}
                    style={{
                      backgroundColor: color.value,
                      boxShadow: isSelected
                        ? `0 0 0 3px ${isPreviewDark ? '#000000' : '#f8fafc'}, 0 0 0 5px ${color.value}, 0 0 14px ${color.value}66`
                        : 'none',
                    }}
                    title={color.name}
                  >
                    {isSelected && <Check className="w-4 h-4 text-white drop-shadow" strokeWidth={2.5} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Reduce Animations Toggle */}
          <div className="py-4 border-b border-black/[0.06] dark:border-white/[0.07] flex items-center gap-3.5">
            <IconBadge tint="#60a5fa">
              <Play className="w-[17px] h-[17px]" strokeWidth={1.85} />
            </IconBadge>
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                Reduzir animações
              </p>
              <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                Torna transições e efeitos mais simples
              </p>
            </div>
            <ToggleSwitch
              checked={settings.animationsEnabled === false}
              onChange={() =>
                onUpdateSettings((prev) => ({
                  ...prev,
                  animationsEnabled: !prev.animationsEnabled,
                }))
              }
              accentColor={accentColor}
              label="Reduzir animações"
            />
          </div>

          {/* Interface Size Selector */}
          <div className="py-4">
            <button
              type="button"
              onClick={() => setShowScaleOptions((prev) => !prev)}
              className="w-full flex items-center gap-3.5 text-left"
            >
              <IconBadge tint="#94a3b8">
                <span className="font-display text-sm font-semibold">Aa</span>
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Tamanho da interface
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                  Ajuste textos, ícones e controles
                </p>
              </div>
              <span className="text-xs text-gray-500 dark:text-white/55">
                {getScaleLabel(settings.fontSizeMultiplier)}
              </span>
              <ChevronRight
                className={`w-4 h-4 text-gray-400 dark:text-white/35 transition-transform ${
                  showScaleOptions ? 'rotate-90' : ''
                }`}
              />
            </button>

            {showScaleOptions && (
              <div className="mt-3.5 grid grid-cols-4 gap-1.5 animate-settings-enter">
                {UI_SCALE_OPTIONS.map((opt) => {
                  const active = getScaleLabel(settings.fontSizeMultiplier) === opt.label;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() =>
                        onUpdateSettings((prev) => ({ ...prev, fontSizeMultiplier: opt.value }))
                      }
                      className={`py-2 rounded-xl text-xs font-medium transition border ${
                        active
                          ? 'text-white border-transparent'
                          : 'bg-black/[0.04] dark:bg-white/[0.06] text-gray-700 dark:text-white/75 border-black/[0.06] dark:border-white/[0.08]'
                      }`}
                      style={active ? { backgroundColor: accentColor } : undefined}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 4. LEITURA EM VOZ ALTA (TTS)              */}
      {/* ========================================= */}
      {page === 'tts' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Leitura em Voz Alta (TTS)" onBack={() => navigateTo('index')} />

          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
            {/* Speed Slider */}
            <div className="pb-5">
              <div className="flex items-center gap-3.5 mb-4">
                <IconBadge tint={accentColor}>
                  <Gauge className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </IconBadge>
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                    Velocidade de narração
                  </p>
                  <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                    Ajuste o ritmo da leitura
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-black/[0.05] dark:bg-white/[0.08] text-gray-800 dark:text-white/90 border border-black/[0.06] dark:border-white/[0.1]">
                  {clampedSpeed.toFixed(1)}x
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={clampedSpeed}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  localStorage.setItem('yubooks_speech_speed', val.toString());
                  onUpdateSettings((prev) => ({ ...prev, defaultSpeechSpeed: val }));
                  audioActions.setSpeed(val);
                }}
                className="ios-slider"
                style={{
                  background: `linear-gradient(to right, ${accentColor} 0%, ${accentColor} ${speedPercent}%, rgba(128,128,128,0.22) ${speedPercent}%, rgba(128,128,128,0.22) 100%)`,
                }}
              />
            </div>

            {/* Pitch Slider */}
            <div className="py-5">
              <div className="flex items-center gap-3.5 mb-4">
                <IconBadge tint="#a78bfa">
                  <AudioLines className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </IconBadge>
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                    Tom de voz (Pitch)
                  </p>
                  <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                    Deixe a voz mais grave ou aguda
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-black/[0.05] dark:bg-white/[0.08] text-gray-800 dark:text-white/90 border border-black/[0.06] dark:border-white/[0.1]">
                  {clampedPitch.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={clampedPitch}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  localStorage.setItem('yubooks_speech_pitch', val.toString());
                  onUpdateSettings((prev) => ({ ...prev, defaultSpeechPitch: val }));
                  audioActions.setPitch(val);
                }}
                className="ios-slider"
                style={{
                  background: `linear-gradient(to right, ${accentColor} 0%, ${accentColor} ${pitchPercent}%, rgba(128,128,128,0.22) ${pitchPercent}%, rgba(128,128,128,0.22) 100%)`,
                }}
              />
            </div>

            {/* Infinite Reading Toggle */}
            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#38bdf8">
                <InfinityIcon className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Leitura infinita
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                  Lê automaticamente o próximo livro ao terminar
                </p>
              </div>
              <ToggleSwitch
                checked={Boolean(settings.infiniteReading)}
                onChange={() =>
                  onUpdateSettings((prev) => ({
                    ...prev,
                    infiniteReading: !prev.infiniteReading,
                  }))
                }
                accentColor={accentColor}
                label="Leitura infinita"
              />
            </div>

            {/* Voice Selection (names only, no gender tags) */}
            <div className="pt-5">
              <p className="text-xs uppercase tracking-wider font-medium text-gray-500 dark:text-white/45 mb-2.5">
                Voz de narração
              </p>
              <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                {audioState.neuralVoices.map((nv) => {
                  const uri = `neural:${nv.id}`;
                  const isSelected = effectiveVoiceUri === uri;
                  return (
                    <button
                      key={uri}
                      type="button"
                      onClick={() => {
                        audioActions.setVoiceUri(uri);
                        onUpdateSettings((prev) => ({ ...prev, defaultVoiceURI: uri }));
                      }}
                      className="w-full py-3.5 flex items-center justify-between text-left active:opacity-75 transition"
                    >
                      <span
                        className={`text-[15px] ${
                          isSelected
                            ? 'font-semibold text-gray-900 dark:text-white'
                            : 'font-normal text-gray-600 dark:text-white/70'
                        }`}
                      >
                        {nv.name}
                      </span>
                      {isSelected && (
                        <Check className="w-4 h-4 flex-shrink-0" style={{ color: accentColor }} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 5. DICIONÁRIO DE PRONÚNCIA                */}
      {/* ========================================= */}
      {page === 'pronunciation' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Dicionário de Pronúncia" onBack={() => navigateTo('index')} />

          <div className="flex items-start gap-3 mb-6">
            <IconBadge tint="#818cf8">
              <BookOpen className="w-[18px] h-[18px]" strokeWidth={1.85} />
            </IconBadge>
            <p className="text-xs text-gray-500 dark:text-white/55 leading-relaxed pt-0.5">
              Personalize a pronúncia de palavras ou abreviações lidas em voz alta.
            </p>
          </div>

          {/* Add Rule Form */}
          <div className="pb-6 border-b border-black/[0.06] dark:border-white/[0.07] flex flex-col gap-3">
            <p className="text-sm font-medium text-gray-900 dark:text-white">Adicionar regra</p>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="text"
                placeholder="Palavra original"
                value={newOrigWord}
                onChange={(e) => setNewOrigWord(e.target.value)}
                className="px-3.5 py-2.5 text-base bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] rounded-xl text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/35 focus:outline-none"
              />
              <input
                type="text"
                placeholder="Pronúncia"
                value={newReplWord}
                onChange={(e) => setNewReplWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddPronunciation();
                }}
                className="px-3.5 py-2.5 text-base bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] rounded-xl text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/35 focus:outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!newOrigWord.trim() || !newReplWord.trim()}
                onClick={handleAddPronunciation}
                className="px-4 py-2 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 transition active:scale-95"
                style={{ backgroundColor: accentColor }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar</span>
              </button>
            </div>
          </div>

          {/* Active Substitutions List */}
          <div className="pt-5">
            <p className="text-sm font-medium text-gray-900 dark:text-white mb-3">
              Substituições ativas ({settings.pronunciations?.length || 0})
            </p>

            {!settings.pronunciations || settings.pronunciations.length === 0 ? (
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.07] bg-black/[0.02] dark:bg-white/[0.03] py-9 px-4 text-center">
                <BookOpen className="w-6 h-6 mx-auto mb-2 text-gray-400 dark:text-white/30" />
                <p className="text-xs text-gray-500 dark:text-white/45">
                  Nenhuma regra cadastrada ainda.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                {settings.pronunciations.map((rule) => {
                  const isEditing = editingRuleId === rule.id;
                  if (isEditing) {
                    return (
                      <div key={rule.id} className="py-3 flex flex-col gap-2">
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={editingRuleOrig}
                            onChange={(e) => setEditingRuleOrig(e.target.value)}
                            className="px-3 py-2 text-base bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] rounded-xl text-gray-900 dark:text-white focus:outline-none"
                          />
                          <input
                            type="text"
                            value={editingRuleRepl}
                            onChange={(e) => setEditingRuleRepl(e.target.value)}
                            className="px-3 py-2 text-base bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.1] rounded-xl text-gray-900 dark:text-white focus:outline-none"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingRuleId(null)}
                            className="px-3 py-1 rounded-full liquid-glass-btn text-xs text-gray-600 dark:text-white/75"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveEditRule}
                            className="px-3.5 py-1 rounded-full text-xs font-semibold text-white"
                            style={{ backgroundColor: accentColor }}
                          >
                            Salvar
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={rule.id} className="py-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 flex items-center gap-2 text-sm">
                        <span className="font-medium text-gray-900 dark:text-white truncate">
                          {rule.original}
                        </span>
                        <span className="text-gray-400 dark:text-white/30 text-xs flex-shrink-0">
                          →
                        </span>
                        <span className="text-gray-600 dark:text-white/70 truncate italic">
                          {rule.replaced}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => handleStartEditRule(rule)}
                          aria-label="Editar regra"
                          className="p-2 rounded-lg text-gray-500 dark:text-white/55 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemovePronunciation(rule.id)}
                          aria-label="Remover regra"
                          className="p-2 rounded-lg text-red-500/80 hover:text-red-500 hover:bg-red-500/10 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 6. BACKUP E ARMAZENAMENTO                 */}
      {/* ========================================= */}
      {page === 'backup' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Backup e Armazenamento" onBack={() => navigateTo('index')} />

          {!user && (
            <p className="text-xs text-gray-500 dark:text-white/55 mb-4 leading-relaxed">
              Sem conta conectada, seus livros e progresso ficam salvos neste dispositivo. Exporte um backup quando quiser guardar uma cópia.
            </p>
          )}

          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
            {/* Export */}
            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#38bdf8">
                <Download className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Exportar dados
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Salvar biblioteca, notas e preferências
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportBackup}
                className="px-4 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-900 dark:text-white flex-shrink-0"
              >
                Exportar
              </button>
            </div>

            {/* Import */}
            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#34d399">
                <Upload className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Importar backup
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Restaurar arquivo JSON salvo
                </p>
              </div>
              <label className="px-4 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-900 dark:text-white flex-shrink-0 cursor-pointer">
                <span>Importar</span>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleImportBackup}
                  className="hidden"
                />
              </label>
            </div>

            {/* Clear Cache */}
            <div className="py-4">
              <div className="flex items-center gap-3.5">
                <IconBadge tint="#f87171">
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.85} />
                </IconBadge>
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                    Limpar cache de leitura
                  </p>
                  <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                    {cacheSizeLabel} em áudio/temporários
                  </p>
                </div>
                {!confirmClearCache && (
                  <button
                    type="button"
                    onClick={() => setConfirmClearCache(true)}
                    className="px-4 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-red-500 dark:text-red-400 flex-shrink-0"
                  >
                    Limpar
                  </button>
                )}
              </div>

              {confirmClearCache && (
                <div className="mt-3 flex items-center justify-between gap-2 pl-[54px] animate-settings-enter">
                  <span className="text-xs text-gray-500 dark:text-white/60">
                    Remover cache sem apagar livros?
                  </span>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      disabled={clearingCache}
                      onClick={() => setConfirmClearCache(false)}
                      className="px-3 py-1 rounded-full liquid-glass-btn text-xs text-gray-700 dark:text-white/80"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={clearingCache}
                      onClick={() => void handleConfirmClearCache()}
                      className="px-3.5 py-1 rounded-full text-xs font-semibold text-white bg-red-500/90 hover:bg-red-500 flex items-center gap-1 disabled:opacity-60"
                    >
                      {clearingCache && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>Limpar</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 7. SOBRE E LEGAL                          */}
      {/* ========================================= */}
      {page === 'about' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Sobre e Legal" onBack={() => navigateTo('index')} />

          <div className="flex flex-col items-center text-center pt-2 pb-7">
            <img
              src={YUBOOKS_BRAND_ICON}
              alt="YuBooks Reader"
              className="w-12 h-12 object-contain mb-2.5 select-none pointer-events-none drop-shadow-sm"
            />
            <div className="font-display text-xl tracking-tight leading-tight">
              <span className="font-bold text-gray-900 dark:text-white">YuBooks</span>{' '}
              <span className="font-light text-gray-600 dark:text-white/80">Reader</span>
            </div>
            <p className="text-[11px] tracking-[0.26em] uppercase text-gray-500 dark:text-white/45 mt-1 font-medium">
              Leitura sem limites
            </p>
          </div>

          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
            <button
              type="button"
              onClick={() => setShowFeedbackModal(true)}
              className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
            >
              <IconBadge tint="#a78bfa">
                <Mail className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Enviar feedback
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Compartilhe sugestões ou reporte um erro
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => navigateTo('privacy')}
              className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
            >
              <IconBadge tint="#34d399">
                <ShieldCheck className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Política de privacidade
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Como protegemos seus dados
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => navigateTo('terms')}
              className="w-full py-4 flex items-center gap-3.5 text-left active:opacity-70 transition group"
            >
              <IconBadge tint="#60a5fa">
                <FileText className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Termos de uso
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 truncate mt-0.5">
                  Condições de uso do aplicativo
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-gray-400 dark:text-white/35 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
            </button>

            <div className="py-4 flex items-center gap-3.5">
              <IconBadge tint="#94a3b8">
                <Info className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </IconBadge>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
                  Versão do app
                </p>
                <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5">
                  v{APP_VERSION} • Sync Google
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 8. POLÍTICA DE PRIVACIDADE                */}
      {/* ========================================= */}
      {page === 'privacy' && (
        <div className="animate-settings-enter">
          <SubPageHeader
            title="Política de privacidade"
            onBack={() => navigateTo(legalBackPage)}
          />
          <div className="space-y-4 text-sm text-gray-700 dark:text-white/75 leading-relaxed">
            <p>
              O YuBooks Reader prioriza a segurança e a privacidade da sua biblioteca pessoal.
            </p>
            <div className="border-t border-black/[0.06] dark:border-white/[0.07] pt-3">
              <p className="font-medium text-gray-900 dark:text-white mb-1">
                1. Armazenamento local
              </p>
              <p className="text-xs text-gray-500 dark:text-white/60">
                Seus livros importados, marcadores, anotações e cache de áudio permanecem salvos no seu dispositivo.
              </p>
            </div>
            <div className="border-t border-black/[0.06] dark:border-white/[0.07] pt-3">
              <p className="font-medium text-gray-900 dark:text-white mb-1">
                2. Sem rastreadores invasivos
              </p>
              <p className="text-xs text-gray-500 dark:text-white/60">
                Não utilizamos rastreadores de publicidade de terceiros nem vendemos informações de uso.
              </p>
            </div>
            <div className="border-t border-black/[0.06] dark:border-white/[0.07] pt-3">
              <p className="font-medium text-gray-900 dark:text-white mb-1">
                3. Conta Google e tradução
              </p>
              <p className="text-xs text-gray-500 dark:text-white/60">
                Quando conectado com o Google, sincronizamos perfil, preferências e progresso. Na tradução, apenas o trecho solicitado é processado.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* 9. TERMOS DE USO                          */}
      {/* ========================================= */}
      {page === 'terms' && (
        <div className="animate-settings-enter">
          <SubPageHeader title="Termos de uso" onBack={() => navigateTo(legalBackPage)} />
          <div className="space-y-4 text-sm text-gray-700 dark:text-white/75 leading-relaxed">
            <p>
              Ao usar o YuBooks Reader, você concorda com as condições abaixo para leitura e gerenciamento dos seus arquivos.
            </p>
            <div className="border-t border-black/[0.06] dark:border-white/[0.07] pt-3">
              <p className="font-medium text-gray-900 dark:text-white mb-1">
                1. Conteúdo do usuário
              </p>
              <p className="text-xs text-gray-500 dark:text-white/60">
                Você é responsável pelos arquivos e eBooks importados no aplicativo e por manter cópias de backup quando desejar.
              </p>
            </div>
            <div className="border-t border-black/[0.06] dark:border-white/[0.07] pt-3">
              <p className="font-medium text-gray-900 dark:text-white mb-1">
                2. Recursos de áudio e tradução
              </p>
              <p className="text-xs text-gray-500 dark:text-white/60">
                Os recursos de síntese de voz e tradução dependem de conexão com a internet quando não estiverem em cache local.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ========================================= */}
      {/* FEEDBACK MODAL                            */}
      {/* ========================================= */}
      {showFeedbackModal && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/45"
          onClick={() => {
            if (!feedbackSending) {
              setFeedbackStatus(null);
              setShowFeedbackModal(false);
            }
          }}
        >
          <div
            className="liquid-glass rounded-3xl p-6 w-full max-w-sm border border-black/10 dark:border-white/15 animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display font-semibold text-base text-gray-900 dark:text-white">
              Enviar feedback
            </h3>
            <p className="text-xs text-gray-500 dark:text-white/55 mt-0.5 mb-4">
              Apenas seu primeiro nome e a mensagem serão enviados.
            </p>

            <textarea
              value={feedbackText}
              onChange={(e) => {
                setFeedbackText(e.target.value);
                if (feedbackStatus) setFeedbackStatus(null);
              }}
              maxLength={2000}
              disabled={feedbackSending}
              placeholder="Digite o que podemos melhorar..."
              className="w-full text-base bg-black/[0.04] dark:bg-white/[0.06] rounded-xl border border-black/10 dark:border-white/10 p-3 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/35 focus:outline-none h-28 no-scrollbar mb-3 resize-none disabled:opacity-60"
            />

            {feedbackStatus && (
              <p
                className={`text-xs mb-3 rounded-xl px-3 py-2 ${
                  feedbackStatus.type === 'success'
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20'
                    : 'bg-red-500/12 text-red-600 dark:text-red-300 border border-red-500/20'
                }`}
              >
                {feedbackStatus.text}
              </p>
            )}

            <div className="flex gap-2 justify-end">
              <button
                type="button"
                disabled={feedbackSending}
                onClick={() => {
                  setFeedbackText('');
                  setFeedbackStatus(null);
                  setShowFeedbackModal(false);
                }}
                className="px-4 py-2 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={feedbackSending || feedbackText.trim().length < 3}
                onClick={async () => {
                  const message = feedbackText.trim();
                  if (message.length < 3 || feedbackSending) return;
                  const firstName = (userProfile.name || '').trim().split(/\s+/)[0] || 'Leitor';
                  setFeedbackSending(true);
                  setFeedbackStatus(null);
                  try {
                    if (isCapacitorNative()) {
                      await sendFeedbackDirect(firstName, message);
                    } else {
                      const res = await fetch('/api/feedback', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ firstName, message }),
                      });
                      const raw = await res.text();
                      let data: any = null;
                      try {
                        data = raw ? JSON.parse(raw) : null;
                      } catch {
                        data = null;
                      }
                      if (!res.ok) {
                        throw new Error(data?.error || 'Falha ao enviar feedback.');
                      }
                    }
                    setFeedbackText('');
                    setFeedbackStatus({
                      type: 'success',
                      text: 'Feedback enviado com sucesso!',
                    });
                    window.setTimeout(() => {
                      setFeedbackStatus(null);
                      setShowFeedbackModal(false);
                    }, 1600);
                  } catch (err: any) {
                    setFeedbackStatus({
                      type: 'error',
                      text: err?.message || 'Não foi possível enviar agora.',
                    });
                  } finally {
                    setFeedbackSending(false);
                  }
                }}
                className="px-4 py-2 rounded-full text-xs text-white font-semibold hover:brightness-110 disabled:opacity-50 flex items-center gap-1.5"
                style={{ backgroundColor: accentColor }}
              >
                {feedbackSending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{feedbackSending ? 'Enviando...' : 'Enviar'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default Settings;
