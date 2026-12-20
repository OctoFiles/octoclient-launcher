import { LogOut, MessageSquare, Plus, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../../components/ui/Button";
import { errorMessage, invoke, listenEvent } from "../../lib/bridge";
import {
  friendsApi,
  type ChatMessage,
  type FriendView,
  type GroupView,
} from "../../lib/friends";
import { parseLook } from "../../lib/party-look";

/** How long a party message stays above the member's head. */
const BUBBLE_MS = 20_000;

function ChatAvatar({ name, skin }: { name: string; skin?: string }) {
  return (
    <span className="party__avatar">
      {skin ? (
        <img src={skin} alt="" draggable={false} />
      ) : (
        <span className="party__initial">{name.slice(0, 1).toUpperCase()}</span>
      )}
    </span>
  );
}

interface PartyPanelProps {
  party: GroupView;
  friends: FriendView[];
  me: FriendView;
  onChanged: () => void;
  onOpenChat: (group: GroupView) => void;
}

/**
 * Party view above the friends list: everyone side by side with their skin and
 * equipped cosmetics, the latest party message above each head, and a plus on
 * every friend to invite them.
 */
export function PartyPanel({ party, friends, me, onChanged, onOpenChat }: PartyPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadouts, setLoadouts] = useState<Record<string, string>>({});
  const [skins, setSkins] = useState<Record<string, string>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requested = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const thread = await friendsApi.groupMessages(party.id, 0);
      setMessages(thread.messages);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [party.id]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    // A pushed event refreshes the party instantly; the timer is the fallback.
    let dispose: (() => void) | undefined;
    let active = true;
    void listenEvent("friends://event", () => void load()).then((cleanup) => {
      if (active) dispose = cleanup;
      else cleanup();
    });
    return () => {
      active = false;
      window.clearInterval(timer);
      dispose?.();
    };
  }, [load]);

  const memberUuids = useMemo(
    () => party.members.map((member) => member.uuid).sort().join(","),
    [party.members],
  );

  // Cosmetics are polled: equipping something in another launcher has to show
  // up on the party cards without anyone reopening the tab.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void friendsApi
        .loadouts(party.members.map((member) => member.uuid))
        .then((result) => {
          if (active) setLoadouts(result);
        })
        .catch(() => {
          /* cosmetics are optional; the party still works without them */
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [memberUuids, party.members]);

  // Skins are resolved once per member; failures leave the initial in place.
  useEffect(() => {
    for (const member of party.members) {
      if (requested.current.has(member.name)) continue;
      requested.current.add(member.name);
      void invoke<{ skinDataUrl: string }>("resolve_minecraft_skin", { query: member.name })
        .then((skin) => {
          if (skin?.skinDataUrl) {
            setSkins((current) => ({ ...current, [member.name]: skin.skinDataUrl }));
          }
        })
        .catch(() => {
          /* unknown skin: keep the initial */
        });
    }
  }, [party.members]);

  /** Newest own message per member, while it is fresh enough to be a bubble. */
  const bubbles = useMemo(() => {
    const latest: Record<string, ChatMessage> = {};
    const now = Date.now();
    for (const message of messages) {
      const sent = new Date(message.sentAt).getTime();
      if (Number.isNaN(sent) || now - sent > BUBBLE_MS) continue;
      const previous = latest[message.from];
      if (!previous || message.id > previous.id) latest[message.from] = message;
    }
    return latest;
  }, [messages]);

  const invitable = friends.filter(
    (friend) => !party.members.some((member) => member.uuid === friend.uuid),
  );

  async function invite(friend: FriendView) {
    setBusy(friend.uuid);
    try {
      await friendsApi.groupAdd(party.id, friend.uuid);
      onChanged();
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function leave() {
    try {
      await friendsApi.leaveGroup(party.id);
      onChanged();
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <section className="party">
      <header className="party__head">
        <span className="party__badge">
          <Users size={14} />
        </span>
        <h2>Party</h2>
        <span className="party__count">{party.members.length} Mitglieder</span>
        <div className="party__actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => setPickerOpen((open) => !open)}
          >
            Einladen
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<MessageSquare size={14} />}
            onClick={() => onOpenChat(party)}
          >
            Chat
          </Button>
          <Button variant="ghost" size="sm" icon={<LogOut size={14} />} onClick={() => void leave()}>
            Verlassen
          </Button>
        </div>
      </header>

      {error ? (
        <div className="friends__banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="party__row">
        {party.members.map((member) => {
          const look = parseLook(loadouts[member.uuid]);
          const bubble = bubbles[member.uuid];
          const body =
            bubble?.kind === "gif" ? "GIF" : bubble?.kind === "image" ? "Bild" : bubble?.body;
          return (
            <div key={member.uuid} className="party__member">
              <div className={`party__bubble${bubble ? " party__bubble--on" : ""}`}>
                {body ? <span>{body}</span> : null}
              </div>
              <div className="party__portrait" style={{ borderColor: look.accent }}>
                <ChatAvatar name={member.name} skin={skins[member.name]} />
                <span className={`party__dot party__dot--${member.status}`} />
              </div>
              <span className="party__name">
                {member.name}
                {member.uuid === me.uuid ? " (du)" : ""}
              </span>
              <span className="party__cosmetics">{look.labels.join(" · ")}</span>
            </div>
          );
        })}

        <button
          type="button"
          className="party__plus"
          title="Spieler in die Party einladen"
          aria-label="Spieler in die Party einladen"
          onClick={() => setPickerOpen((open) => !open)}
        >
          <Plus size={22} />
          <span>Einladen</span>
        </button>
      </div>

      {pickerOpen ? (
        <div className="party__picker">
          <span className="party__picker-title">Freunde in die Party einladen</span>
          {invitable.length === 0 ? (
            <span className="friends__empty">Alle Freunde sind schon in der Party.</span>
          ) : (
            <div className="party__friends">
              {invitable.map((friend) => (
                <button
                  key={friend.uuid}
                  type="button"
                  className="party__friend"
                  disabled={busy === friend.uuid}
                  onClick={() => void invite(friend)}
                  title={`${friend.name} einladen`}
                >
                  <ChatAvatar name={friend.name} skin={skins[friend.name]} />
                  <span className="party__friend-name">{friend.name}</span>
                  <Plus size={13} />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
