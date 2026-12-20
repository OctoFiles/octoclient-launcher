import { AlertTriangle, CheckCircle2, Info, MessageSquare, X } from "lucide-react";

import type { ChatToastTarget, Toast } from "../../state/LauncherProvider";

const ICONS = {
  info: Info,
  success: CheckCircle2,
  error: AlertTriangle,
};

interface ToastsProps {
  toasts: Toast[];
  onDismiss: (id: string) => void;
  /** Opens the conversation a message toast belongs to. */
  onOpenChat?: (chat: ChatToastTarget) => void;
}

export function Toasts({ toasts, onDismiss, onOpenChat }: ToastsProps) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind];
        const chat = toast.chat;
        return (
          <div key={toast.id} className={`toast toast--${toast.kind}`}>
            <Icon size={16} className="toast__icon" />
            {chat && onOpenChat ? (
              <button
                type="button"
                className="toast__open"
                onClick={() => onOpenChat(chat)}
                title={`Chat mit ${chat.name} öffnen und antworten`}
              >
                <span className="toast__text">{toast.message}</span>
                <span className="toast__reply">
                  <MessageSquare size={11} />
                  Antworten
                </span>
              </button>
            ) : (
              <span className="toast__text">{toast.message}</span>
            )}
            <button
              type="button"
              className="toast__close"
              onClick={() => onDismiss(toast.id)}
              aria-label="Hinweis schließen"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
