import React, { useState } from 'react';
import {
  Mail,
  BookOpen,
  Loader2,
  Eye,
  EyeOff,
  X,
  ArrowLeft,
} from 'lucide-react';
import { YUBOOKS_BRAND_ICON } from '../assets/logo';
import { useAuth } from '../contexts/AuthContext';

interface WelcomeScreenProps {
  onContinueWithoutLogin: () => void;
  onAuthenticated?: (method: 'google' | 'email') => void;
}

function GoogleLogo({ className = 'w-[18px] h-[18px]' }: { className?: string }) {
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

export default function WelcomeScreen({
  onContinueWithoutLogin,
  onAuthenticated,
}: WelcomeScreenProps) {
  const {
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    sendPasswordReset,
    isSigningIn,
    authError,
    clearAuthError,
  } = useAuth();

  const [showEmailModal, setShowEmailModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [legalDoc, setLegalDoc] = useState<'privacy' | 'terms' | null>(null);

  const handleGoogleClick = async () => {
    clearAuthError();
    setEmailFeedback(null);
    await signInWithGoogle();
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || !passwordInput) {
      setEmailFeedback({ type: 'error', text: 'Preencha e-mail e senha.' });
      return;
    }

    setEmailBusy(true);
    setEmailFeedback(null);
    clearAuthError();

    const result =
      authMode === 'login'
        ? await signInWithEmail(emailInput, passwordInput)
        : await registerWithEmail(emailInput, passwordInput);

    setEmailBusy(false);

    if (result.ok) {
      onAuthenticated?.('email');
      setShowEmailModal(false);
    } else {
      setEmailFeedback({
        type: 'error',
        text: result.error || 'Não foi possível concluir a autenticação.',
      });
    }
  };

  const handleForgotPassword = async () => {
    if (!emailInput.trim()) {
      setEmailFeedback({
        type: 'error',
        text: 'Informe seu e-mail acima para recuperar a senha.',
      });
      return;
    }
    setEmailBusy(true);
    setEmailFeedback(null);
    const result = await sendPasswordReset(emailInput);
    setEmailBusy(false);
    setEmailFeedback(
      result.ok
        ? { type: 'success', text: result.message || 'E-mail de recuperação enviado.' }
        : { type: 'error', text: result.error || 'Erro ao enviar e-mail.' }
    );
  };

  return (
    <div className="relative app-shell bg-[#040812] text-white flex flex-col justify-between overflow-y-auto native-scroll no-scrollbar select-none min-h-screen">
      {/* Fixed full vertical wallpaper — eager & sync decoded so it appears immediately without flicker */}
      <div
        aria-hidden="true"
        className="fixed inset-0 z-0 flex justify-center bg-[#040812] overflow-hidden pointer-events-none"
        style={{
          backgroundImage: 'url("/assets/aistudio/158_Sem_Ti_tulo_20261229183842_16a971d0.png")',
          backgroundSize: 'min(100%, 480px) auto',
          backgroundPosition: 'top center',
          backgroundRepeat: 'no-repeat',
          transform: 'translateZ(0)',
        }}
      >
        <img
          src="/assets/aistudio/158_Sem_Ti_tulo_20261229183842_16a971d0.png"
          alt="Ambiente noturno acolhedor de leitura"
          loading="eager"
          fetchPriority="high"
          decoding="sync"
          className="w-full max-w-[480px] h-full object-cover object-top select-none pointer-events-none"
          draggable={false}
        />
        {/* Subtle bottom fade to guarantee text and buttons contrast */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-1/3 pointer-events-none"
          style={{
            background:
              'linear-gradient(to bottom, rgba(4, 8, 18, 0) 0%, rgba(4, 8, 18, 0.45) 50%, #040812 100%)',
          }}
        />
      </div>

      {/* Main Branding + Entry Actions positioned nicely below the cat illustration */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-end px-6 pt-[43svh] pb-[max(1.5rem,env(safe-area-inset-bottom))] max-w-md w-full mx-auto">
        {/* Centered Official YuBooks Emblem & Title */}
        <div className="flex flex-col items-center text-center mt-1 mb-5">
          <div className="relative mb-3">
            <div
              aria-hidden="true"
              className="absolute -inset-4 rounded-full blur-2xl opacity-35 pointer-events-none"
              style={{
                background: 'radial-gradient(circle, #38bdf8 0%, #2563eb 55%, transparent 80%)',
              }}
            />
            <img
              src={YUBOOKS_BRAND_ICON}
              alt="YuBooks Reader"
              className="relative w-16 h-16 object-contain select-none pointer-events-none drop-shadow-[0_6px_18px_rgba(37,99,235,0.35)]"
            />
          </div>

          <h1 className="font-display text-[32px] font-bold tracking-tight leading-none">
            <span className="text-white">Yu</span>
            <span className="text-[#1ea2ff]">Books</span>
          </h1>
          <p className="mt-1.5 text-[11px] font-medium tracking-[0.34em] uppercase text-[#8295b0]">
            READER
          </p>
        </div>

        {/* Auth & Entry Actions */}
        <div className="w-full max-w-[336px] flex flex-col gap-3">
          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => void handleGoogleClick()}
            className="w-full h-[50px] px-5 rounded-full bg-[#131b2c]/90 hover:bg-[#192338] border border-white/[0.11] text-white text-[14.5px] font-medium flex items-center justify-center gap-3 shadow-[0_6px_20px_rgba(0,0,0,0.35),inset_0_0.5px_0_rgba(255,255,255,0.12)] transition active:scale-[0.985] disabled:opacity-60"
          >
            {isSigningIn ? (
              <Loader2 className="w-[18px] h-[18px] animate-spin text-sky-400" />
            ) : (
              <GoogleLogo />
            )}
            <span>Continuar com o Google</span>
          </button>

          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => {
              clearAuthError();
              setEmailFeedback(null);
              setShowEmailModal(true);
            }}
            className="w-full h-[50px] px-5 rounded-full bg-[#131b2c]/90 hover:bg-[#192338] border border-white/[0.11] text-white text-[14.5px] font-medium flex items-center justify-center gap-3 shadow-[0_6px_20px_rgba(0,0,0,0.35),inset_0_0.5px_0_rgba(255,255,255,0.12)] transition active:scale-[0.985] disabled:opacity-60"
          >
            <Mail className="w-[18px] h-[18px] text-white/85" strokeWidth={1.85} />
            <span>Continuar com e-mail</span>
          </button>

          <button
            type="button"
            disabled={isSigningIn}
            onClick={onContinueWithoutLogin}
            className="w-full h-[46px] px-5 rounded-full bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[#cbd5e1] hover:text-white text-[13.5px] font-medium flex items-center justify-center gap-2.5 transition active:scale-[0.985] mt-0.5"
          >
            <BookOpen className="w-[16px] h-[16px] text-sky-400/90" strokeWidth={1.85} />
            <span>Continuar sem login</span>
          </button>

          {authError && (
            <p className="text-xs text-red-400 text-center mt-1 leading-relaxed px-2">
              {authError}
            </p>
          )}
        </div>

        {/* Footer Legal Links & Subtle Note */}
        <div className="pt-6 flex flex-col items-center gap-1.5 text-center">
          <div className="flex items-center justify-center gap-3 text-[11.5px] text-[#7c97bb]">
            <button
              type="button"
              onClick={() => setLegalDoc('privacy')}
              className="hover:text-white transition"
            >
              Política de privacidade
            </button>
            <span aria-hidden="true" className="text-white/25">|</span>
            <button
              type="button"
              onClick={() => setLegalDoc('terms')}
              className="hover:text-white transition"
            >
              Termos de uso
            </button>
          </div>
          <p className="text-[10.5px] text-[#64748b]">
            Você pode usar localmente e conectar ou exportar backups quando quiser.
          </p>
        </div>
      </div>

      {/* Email Auth Modal */}
      {showEmailModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-5 animate-fade-in"
          onClick={() => setShowEmailModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl liquid-glass border border-white/15 p-6 text-white shadow-2xl animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <button
                type="button"
                onClick={() => setShowEmailModal(false)}
                aria-label="Voltar"
                className="w-8 h-8 rounded-full bg-white/[0.07] hover:bg-white/[0.12] flex items-center justify-center text-white/80 transition"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <h2 className="font-display font-semibold text-base">
                {authMode === 'login' ? 'Entrar com e-mail' : 'Criar conta'}
              </h2>
              <button
                type="button"
                onClick={() => setShowEmailModal(false)}
                aria-label="Fechar"
                className="w-8 h-8 rounded-full bg-white/[0.07] hover:bg-white/[0.12] flex items-center justify-center text-white/80 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 p-1 rounded-2xl bg-white/[0.06] border border-white/[0.08] mb-4">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setEmailFeedback(null);
                }}
                className={`py-2 rounded-xl text-xs font-semibold transition ${
                  authMode === 'login'
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-white/55 hover:text-white/80'
                }`}
              >
                Entrar
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setEmailFeedback(null);
                }}
                className={`py-2 rounded-xl text-xs font-semibold transition ${
                  authMode === 'register'
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-white/55 hover:text-white/80'
                }`}
              >
                Criar conta
              </button>
            </div>

            {emailFeedback && (
              <div
                className={`mb-4 px-3.5 py-2.5 rounded-2xl text-xs leading-relaxed border ${
                  emailFeedback.type === 'success'
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/15 border-red-500/30 text-red-300'
                }`}
              >
                {emailFeedback.text}
              </div>
            )}

            <form onSubmit={handleEmailSubmit} className="flex flex-col gap-3">
              <div>
                <label className="text-[11px] text-white/60 block mb-1.5">
                  E-mail
                </label>
                <input
                  type="email"
                  autoComplete="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="voce@exemplo.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.06] border border-white/[0.12] text-base text-white placeholder-white/30 focus:outline-none focus:border-sky-400"
                />
              </div>

              <div>
                <label className="text-[11px] text-white/60 block mb-1.5">
                  Senha
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={authMode === 'login' ? 'Sua senha' : 'Mínimo de 6 caracteres'}
                    className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-white/[0.06] border border-white/[0.12] text-base text-white placeholder-white/30 focus:outline-none focus:border-sky-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-white/45 hover:text-white"
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={emailBusy}
                className="w-full h-[46px] mt-1 rounded-full bg-[#1ea2ff] hover:bg-[#1991eb] text-white text-sm font-semibold flex items-center justify-center gap-2 transition active:scale-[0.985] disabled:opacity-60"
              >
                {emailBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{authMode === 'login' ? 'Entrar' : 'Criar conta'}</span>
              </button>
            </form>

            {authMode === 'login' && (
              <button
                type="button"
                disabled={emailBusy}
                onClick={() => void handleForgotPassword()}
                className="mt-4 block mx-auto text-xs font-medium text-white/55 hover:text-white transition"
              >
                Esqueci minha senha
              </button>
            )}
          </div>
        </div>
      )}

      {/* Privacy / Terms Modal */}
      {legalDoc && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-5 animate-fade-in"
          onClick={() => setLegalDoc(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl liquid-glass border border-white/15 p-6 text-white shadow-2xl max-h-[80vh] overflow-y-auto native-scroll no-scrollbar animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display font-semibold text-base">
                {legalDoc === 'privacy' ? 'Política de privacidade' : 'Termos de uso'}
              </h2>
              <button
                type="button"
                onClick={() => setLegalDoc(null)}
                aria-label="Fechar"
                className="w-8 h-8 rounded-full bg-white/[0.07] hover:bg-white/[0.12] flex items-center justify-center text-white/80 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {legalDoc === 'privacy' ? (
              <div className="space-y-3.5 text-xs text-white/75 leading-relaxed">
                <p>
                  O YuBooks Reader prioriza a segurança e a privacidade da sua biblioteca pessoal.
                </p>
                <div className="border-t border-white/10 pt-3">
                  <p className="font-semibold text-white mb-1">1. Armazenamento local</p>
                  <p>
                    Seus livros importados, marcadores, anotações e preferências ficam salvos no seu dispositivo mesmo sem conta conectada.
                  </p>
                </div>
                <div className="border-t border-white/10 pt-3">
                  <p className="font-semibold text-white mb-1">2. Sincronização opcional</p>
                  <p>
                    Ao entrar com o Google ou e-mail, sincronizamos seu perfil, preferências e progresso de leitura com sua conta.
                  </p>
                </div>
                <div className="border-t border-white/10 pt-3">
                  <p className="font-semibold text-white mb-1">3. Sem rastreadores invasivos</p>
                  <p>
                    Não utilizamos rastreadores de publicidade de terceiros nem vendemos informações de uso.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5 text-xs text-white/75 leading-relaxed">
                <p>
                  Ao usar o YuBooks Reader, você concorda com as condições abaixo para leitura e gerenciamento dos seus arquivos.
                </p>
                <div className="border-t border-white/10 pt-3">
                  <p className="font-semibold text-white mb-1">1. Conteúdo do usuário</p>
                  <p>
                    Você é responsável pelos arquivos e eBooks importados no aplicativo e por manter cópias de backup quando utilizar o modo local.
                  </p>
                </div>
                <div className="border-t border-white/10 pt-3">
                  <p className="font-semibold text-white mb-1">2. Recursos de áudio e tradução</p>
                  <p>
                    Os recursos de síntese de voz e tradução utilizam conexão com a internet quando não estiverem em cache local.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
