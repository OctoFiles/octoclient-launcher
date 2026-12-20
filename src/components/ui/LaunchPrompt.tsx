import { Gamepad2, X } from "lucide-react";

interface LaunchPromptProps {
  name: string;
  onStart: () => void;
  onDismiss: () => void;
}

/**
 * Bottom prompt shown when a party member starts Minecraft: one click starts
 * the same launcher setup instead of alt-tabbing back to the chat.
 */
export function LaunchPrompt({ name, onStart, onDismiss }: LaunchPromptProps) {
  return (
    <div className="launch-prompt" role="alertdialog" aria-live="assertive">
      <span className="launch-prompt__icon" aria-hidden="true">
        <Gamepad2 size={17} />
      </span>
      <span className="launch-prompt__text">
        <strong>{name}</strong> startet Minecraft. Auch starten?
      </span>
      <button type="button" className="launch-prompt__accept" onClick={onStart}>
        Auch starten
      </button>
      <button
        type="button"
        className="launch-prompt__close"
        onClick={onDismiss}
        aria-label="Hinweis schließen"
      >
        <X size={13} />
      </button>
    </div>
  );
}
