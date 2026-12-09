(() => {
  const form = document.getElementById("searchForm");
  const input = document.getElementById("videoUrl");
  const searchBtn = document.getElementById("searchBtn");
  const status = document.getElementById("statusMessage");
  const result = document.getElementById("videoContainer");
  const thumbnail = document.getElementById("videoThumbnail");
  const contentType = document.getElementById("contentType");
  const resultTitle = document.getElementById("resultTitle");
  const resultDescription = document.getElementById("resultDescription");
  const playlistButton = document.getElementById("playlistDownloadBtn");
  const downloadButtons = [...document.querySelectorAll("[data-format]")];
  let currentUrl = "";
  let isPlaylist = false;
  let busy = false;

  function parseYouTubeUrl(value) {
    try {
      const url = new URL(value.trim());
      const host = url.hostname.toLowerCase();
      const validHost = host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com");
      if (!validHost || !["http:", "https:"].includes(url.protocol)) return null;

      let videoId = url.searchParams.get("v");
      if (host === "youtu.be") videoId = url.pathname.split("/").filter(Boolean)[0] || null;
      if (!videoId) {
        const parts = url.pathname.split("/").filter(Boolean);
        if (["shorts", "embed", "live"].includes(parts[0])) videoId = parts[1] || null;
      }
      const playlistId = url.searchParams.get("list");
      if (!videoId && !playlistId) return null;
      return { url: url.toString(), videoId, playlistId };
    } catch {
      return null;
    }
  }

  function setBusy(value, message) {
    busy = value;
    searchBtn.disabled = value;
    downloadButtons.forEach(button => button.disabled = value);
    playlistButton.disabled = value;
    searchBtn.textContent = value ? "Espera…" : "Buscar";
    if (message) status.textContent = message;
  }

  function reset() {
    currentUrl = "";
    isPlaylist = false;
    busy = false;
    form.classList.remove("hidden");
    result.classList.add("hidden");
    status.textContent = "";
    input.value = "";
    thumbnail.removeAttribute("src");
    thumbnail.classList.add("hidden");
    setBusy(false);
    input.focus();
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (busy) return;

    const parsed = parseYouTubeUrl(input.value);
    if (!parsed) {
      status.textContent = "Introduce un enlace válido de YouTube.";
      input.focus();
      return;
    }

    currentUrl = parsed.url;
    isPlaylist = Boolean(parsed.playlistId);
    form.classList.add("hidden");
    result.classList.remove("hidden");
    status.textContent = "";

    contentType.textContent = isPlaylist ? "PLAYLIST DETECTADA" : "VÍDEO DETECTADO";
    resultTitle.textContent = isPlaylist ? "Tu playlist está lista" : "Tu vídeo está listo";
    resultDescription.textContent = isPlaylist
      ? "Descargaremos las pistas disponibles y las agruparemos en un ZIP."
      : "Elige MP3, MP4 o ambos formatos en un ZIP.";

    if (parsed.videoId) {
      thumbnail.src = "https://img.youtube.com/vi/" + encodeURIComponent(parsed.videoId) + "/hqdefault.jpg";
      thumbnail.classList.remove("hidden");
      thumbnail.onerror = () => thumbnail.classList.add("hidden");
    } else {
      thumbnail.classList.add("hidden");
    }

    downloadButtons.forEach(button => {
      button.classList.toggle("hidden", isPlaylist);
    });
    playlistButton.classList.toggle("hidden", !isPlaylist);
  });

  async function download(endpoint, payload, fallbackName, button) {
    if (busy) return;
    setBusy(true, "Preparando la descarga… No cierres esta página.");
    if (button) button.setAttribute("aria-busy", "true");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        let message = "No se ha podido completar la descarga.";
        try {
          const data = await response.json();
          if (data.error) message = data.error;
        } catch {}
        throw new Error(message);
      }

      const blob = await response.blob();
      const filename = response.headers.get("X-Filename") || fallbackName;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      status.textContent = "Descarga preparada. Si Safari no la guarda automáticamente, revisa Descargas en Archivos.";
    } catch (error) {
      status.textContent = error.message || "Ha ocurrido un error. Inténtalo de nuevo.";
    } finally {
      setBusy(false);
      if (button) button.removeAttribute("aria-busy");
    }
  }

  downloadButtons.forEach(button => {
    button.addEventListener("click", () => {
      const format = button.dataset.format;
      download("/download", { url: currentUrl, format }, format === "both" ? "video-audio.zip" : "video." + format, button);
    });
  });

  playlistButton.addEventListener("click", () => {
    download("/download-playlist", { url: currentUrl }, "playlist-mp3.zip", playlistButton);
  });

  document.getElementById("newSearchBtn").addEventListener("click", reset);

  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/service-worker.js").catch(error => {
        console.warn("No se pudo registrar el service worker:", error);
      });
    });
  }
})();