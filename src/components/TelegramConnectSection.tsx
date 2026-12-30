import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Loader2, LogOut, Send, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  clearAuthedTelegramBlobCache,
  disconnectTelegram,
  fetchTelegramStatus,
  sendTelegramCode,
  signInTelegram,
} from '../utils/telegramClient';

type FlowStep = 'idle' | 'phone' | 'code' | 'password';

interface TelegramConnectSectionProps {
  accentColor: string;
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

export default function TelegramConnectSection({ accentColor }: TelegramConnectSectionProps) {
  const { user, isSigningIn, signInWithGoogle } = useAuth();

  const [checking, setChecking] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connectedAt, setConnectedAt] = useState<string | null>(null);
  const [step, setStep] = useState<FlowStep>('idle');

  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadStatus = useCallback(async () => {
    if (!user || !user.emailVerified) {
      setConnected(false);
      setConnectedAt(null);
      return;
    }
    setChecking(true);
    try {
      const status = await fetchTelegramStatus();
      if (status.ok) {
        setConnected(status.connected);
        setConnectedAt(status.connectedAt);
      }
    } catch {
      // Keep current connection state on transient network failure
    } finally {
      setChecking(false);
    }
  }, [user]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const resetFlow = () => {
    setStep('idle');
    setPhone('');
    setCode('');
    setPassword('');
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (phone.trim().replace(/\D/g, '').length < 8) {
      setErrorMsg('Informe o número com DDI e DDD.');
      return;
    }
    setBusy(true);
    const res = await sendTelegramCode(phone.trim());
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Falha ao enviar código. Tente de novo');
      return;
    }
    setCode('');
    setPassword('');
    setStep('code');
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!code.trim()) {
      setErrorMsg('Digite o código recebido no Telegram.');
      return;
    }
    setBusy(true);
    const res = await signInTelegram({ code: code.trim() });
    setBusy(false);
    if (res.needsPassword) {
      setPassword('');
      setInfoMsg(res.message || 'Digite sua senha de duas etapas');
      setStep('password');
      return;
    }
    if (!res.ok) {
      setErrorMsg(res.error || 'Código inválido');
      return;
    }
    setConnected(true);
    setConnectedAt(res.connectedAt || new Date().toISOString());
    resetFlow();
    window.dispatchEvent(new CustomEvent('yubooks:telegram-changed', { detail: { connected: true } }));
  };

  const handleVerifyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!password) {
      setErrorMsg('Digite sua senha de duas etapas.');
      return;
    }
    setBusy(true);
    const res = await signInTelegram({ password });
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Senha incorreta');
      return;
    }
    setConnected(true);
    setConnectedAt(res.connectedAt || new Date().toISOString());
    resetFlow();
    window.dispatchEvent(new CustomEvent('yubooks:telegram-changed', { detail: { connected: true } }));
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setErrorMsg(null);
    const res = await disconnectTelegram();
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Não foi possível desconectar agora.');
      return;
    }
    clearAuthedTelegramBlobCache();
    setConnected(false);
    setConnectedAt(null);
    setConfirmDisconnect(false);
    resetFlow();
    window.dispatchEvent(new CustomEvent('yubooks:telegram-changed', { detail: { connected: false } }));
  };

  return (
    <div className="py-4 flex flex-col gap-3">
      <div className="flex items-center gap-3.5">
        <div
          className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 border border-black/[0.06] dark:border-white/[0.08]"
          style={{ backgroundColor: 'rgba(34, 158, 217, 0.14)', color: '#229ED9' }}
        >
          <Send className="w-[18px] h-[18px]" strokeWidth={1.85} />
        </div>

        <div className="flex-1 min-w-0">
          <p className="text-[15px] font-medium text-gray-900 dark:text-white leading-tight">
            Telegram
          </p>
          <p className="text-xs text-gray-500 dark:text-white/50 mt-0.5 flex items-center gap-1.5 truncate">
            {!user ? (
              <span>Entre na sua conta para conectar</span>
            ) : checking ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Verificando...</span>
              </>
            ) : connected ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block flex-shrink-0" />
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  Telegram conectado
                </span>
                {connectedAt && (
                  <span className="text-gray-400 dark:text-white/35 truncate">
                    · {new Date(connectedAt).toLocaleDateString('pt-BR')}
                  </span>
                )}
              </>
            ) : (
              <span>Acesse seus canais direto no app</span>
            )}
          </p>
        </div>

        {!user ? (
          <button
            type="button"
            disabled={isSigningIn}
            onClick={signInWithGoogle}
            className="px-3.5 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-gray-900 dark:text-white flex items-center gap-1.5 disabled:opacity-50 flex-shrink-0"
          >
            {isSigningIn ? <Loader2 className="w-3 h-3 animate-spin" /> : <GoogleIcon className="w-3.5 h-3.5" />}
            <span>Entrar</span>
          </button>
        ) : connected ? (
          !confirmDisconnect && (
            <button
              type="button"
              onClick={() => setConfirmDisconnect(true)}
              className="px-3.5 py-1.5 rounded-full liquid-glass-btn text-xs font-medium text-red-600 dark:text-red-400 flex items-center gap-1.5 flex-shrink-0 active:scale-95 transition"
            >
              <LogOut className="w-3 h-3" />
              <span>Desconectar</span>
            </button>
          )
        ) : (
          step === 'idle' && (
            <button
              type="button"
              disabled={!user.emailVerified}
              onClick={() => {
                setErrorMsg(null);
                setInfoMsg(null);
                setStep('phone');
              }}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 flex-shrink-0 active:scale-95 transition disabled:opacity-50"
              style={{ backgroundColor: accentColor }}
            >
              <span>Conectar Telegram</span>
            </button>
          )
        )}
      </div>

      {/* Frosted blur confirmation modal for disconnecting */}
      {connected &&
        confirmDisconnect &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[95] flex items-center justify-center px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/32 backdrop-blur-[4px] animate-fade-in"
            onClick={() => {
              if (!busy) {
                setErrorMsg(null);
                setConfirmDisconnect(false);
              }
            }}
          >
            <div
              className="liquid-glass-premium rounded-[1.85rem] w-full max-w-[336px] shadow-[0_20px_50px_rgba(0,0,0,0.45)] border border-black/10 dark:border-white/15 p-5 flex flex-col gap-4 text-center"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-500 dark:text-red-400 flex items-center justify-center mx-auto">
                <LogOut className="w-5 h-5" />
              </div>

              <div>
                <h4 className="font-display font-bold text-base text-gray-900 dark:text-white">
                  Desconectar Telegram?
                </h4>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5 leading-relaxed">
                  Tem certeza que deseja desconectar sua conta do Telegram? A conexão permanece salva na sua conta até você desfazer.
                </p>
              </div>

              {errorMsg && (
                <p className="text-[11.5px] text-red-500 dark:text-red-400">{errorMsg}</p>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setErrorMsg(null);
                    setConfirmDisconnect(false);
                  }}
                  className="flex-1 py-2.5 rounded-2xl text-xs font-semibold bg-black/[0.05] dark:bg-white/10 hover:bg-black/[0.08] dark:hover:bg-white/15 text-gray-700 dark:text-gray-200 transition disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                  className="flex-1 py-2.5 rounded-2xl text-xs font-semibold bg-red-500 hover:bg-red-600 text-white transition shadow-md active:scale-95 flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Desconectar</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Multi-step inline connection flow */}
      {user && !connected && step !== 'idle' && (
        <div className="ml-[54px] p-4 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.07] dark:border-white/[0.1] flex flex-col gap-3 animate-fade-in">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-900 dark:text-white flex items-center gap-1.5">
              {step === 'password' ? (
                <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-sky-400" />
              )}
              {step === 'phone' && 'Conectar Telegram'}
              {step === 'code' && 'Confirmar código'}
              {step === 'password' && 'Verificação em duas etapas'}
            </span>
            <button
              type="button"
              onClick={resetFlow}
              aria-label="Cancelar"
              className="w-6 h-6 rounded-full hover:bg-black/10 dark:hover:bg-white/10 flex items-center justify-center text-gray-500 dark:text-white/50"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {step === 'phone' && (
            <form onSubmit={handleSendCode} className="flex flex-col gap-2.5">
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+55 11 99999-9999"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.1] dark:border-white/[0.12] text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none focus:border-sky-400"
              />
              {errorMsg && <p className="text-[11.5px] text-red-500 dark:text-red-400">{errorMsg}</p>}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={resetFlow}
                  className="px-3.5 py-2 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-60 active:scale-95 transition"
                  style={{ backgroundColor: accentColor }}
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Enviar código</span>
                </button>
              </div>
            </form>
          )}

          {step === 'code' && (
            <form onSubmit={handleVerifyCode} className="flex flex-col gap-2.5">
              <p className="text-[11.5px] text-gray-500 dark:text-white/55">
                Digite o código enviado no aplicativo do Telegram.
              </p>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="12345"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.1] dark:border-white/[0.12] text-sm tracking-widest text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none focus:border-sky-400"
              />
              {errorMsg && <p className="text-[11.5px] text-red-500 dark:text-red-400">{errorMsg}</p>}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep('phone');
                  }}
                  className="px-3.5 py-2 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                >
                  Voltar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-60 active:scale-95 transition"
                  style={{ backgroundColor: accentColor }}
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Confirmar</span>
                </button>
              </div>
            </form>
          )}

          {step === 'password' && (
            <form onSubmit={handleVerifyPassword} className="flex flex-col gap-2.5">
              {infoMsg && <p className="text-[11.5px] text-sky-600 dark:text-sky-400">{infoMsg}</p>}
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Senha de duas etapas"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-white/[0.06] border border-black/[0.1] dark:border-white/[0.12] text-sm text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-white/30 focus:outline-none focus:border-sky-400"
              />
              {errorMsg && <p className="text-[11.5px] text-red-500 dark:text-red-400">{errorMsg}</p>}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={resetFlow}
                  className="px-3.5 py-2 rounded-full liquid-glass-btn text-xs font-medium text-gray-700 dark:text-white/80"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-full text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-60 active:scale-95 transition"
                  style={{ backgroundColor: accentColor }}
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Entrar</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
