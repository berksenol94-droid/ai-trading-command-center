import { useEffect, useState } from "react";

export default function PwaInstall() {
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installed, setInstalled] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    setInstalled(standalone);

    const onBeforeInstall = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    if ("serviceWorker" in navigator && window.location.protocol === "https:") {
      navigator.serviceWorker.register("/sw.js").catch((error) => {
        console.warn("PWA service worker registration failed:", error);
      });
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  async function install() {
    if (!installPrompt) {
      setHelpOpen((open) => !open);
      return;
    }
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  if (installed) return <div className="pwa-installed" role="status">Uygulama yüklü</div>;

  return (
    <div className="pwa-install-wrap">
      <button className="pwa-install-button" type="button" onClick={install}>
        <span aria-hidden="true">＋</span> Uygulamayı yükle
      </button>
      {helpOpen && (
        <div className="pwa-install-help" role="status">
          <button type="button" aria-label="Kapat" onClick={() => setHelpOpen(false)}>×</button>
          <strong>Telefonuna ekle</strong>
          <p><b>iPhone:</b> Safari'de Paylaş simgesine, ardından “Ana Ekrana Ekle” seçeneğine dokun.</p>
          <p><b>Android:</b> Tarayıcı menüsünden “Uygulamayı yükle” veya “Ana ekrana ekle” seçeneğini seç.</p>
          <p><b>Bilgisayar:</b> Adres çubuğundaki yükleme simgesini kullan.</p>
        </div>
      )}
    </div>
  );
}