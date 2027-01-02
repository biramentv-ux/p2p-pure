import { useState } from "react";
import { useI18n } from "../../i18n";
import { configuredRelays, giftWrapEnabled, rendezvousEnabled, setGiftWrapEnabled, setRendezvousEnabled } from "../../rendezvous/settings";

/**
 * Н2: finding known contacts again over the internet through public Nostr relays. Off by
 * default, with the trade-off said plainly (docs/THREAT_MODEL.md).
 */
export function RendezvousSettings() {
  const { t } = useI18n();
  const [on, setOn] = useState(() => rendezvousEnabled());
  const [wrap, setWrap] = useState(() => giftWrapEnabled());
  return (
    <details className="turn-settings rv-settings">
      <summary>{t("Откриване през интернет")}</summary>
      <label className="confirm-row">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            setRendezvousEnabled(e.target.checked);
          }}
        />
        {t("Намирай познатите ми контакти без нов QR (през публични Nostr релета)")}
      </label>
      <label className="confirm-row">
        <input
          type="checkbox"
          checked={wrap}
          onChange={(e) => {
            setWrap(e.target.checked);
            setGiftWrapEnabled(e.target.checked);
          }}
        />
        {t("Пази поканата за повторно свързване, докато другият е офлайн")}
      </label>
      <p role="note">
        {t(
          "Релетата пренасят само шифрован текст под тема, която се сменя на всеки 15 минути: не виждат кой с кого говори, нито поканата. Виждат обаче IP адреса на устройството и кога публикува. Работи само докато приложението е отворено и отключено и при двамата.",
        )}
      </p>
      <p role="note">
        {t(
          "Запечатаната покана остава на релето до 10 минути, само ако и двамата сте включили тази опция и вече сте се свързвали. Релето пази шифрования текст и вижда ключа на получателя. Съобщения от чата не се пазят. Връзката пак иска и двамата да са онлайн.",
        )}
      </p>
      <p>
        <small>{t("Релета: {list}", { list: configuredRelays().map((u) => u.replace(/^wss?:\/\//, "")).join(", ") })}</small>
      </p>
    </details>
  );
}
