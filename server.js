require("dotenv").config();

const express = require("express");
const cors = require("cors");
const YTDlpWrap = require("yt-dlp-wrap").default;
const path = require("path");
const fs = require("fs");
const os = require("os");
const rateLimit = require("express-rate-limit");
const archiver = require("archiver");

const app = express();
const PORT = process.env.PORT || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");

app.use(express.json({ limit: "1mb" }));
app.use(cors());
app.use(express.static(PUBLIC_DIR));

const limiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 70,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Has alcanzado el límite de descargas. Inténtalo más tarde." }
});

app.use("/download", limiter);
app.use("/download-playlist", limiter);

const ytDlp = new YTDlpWrap();

function parseYouTubeUrl(value) {
    if (typeof value !== "string" || value.length > 2048) return null;

    try {
        const url = new URL(value.trim());
        const hostname = url.hostname.toLowerCase();
        const allowedHost =
            hostname === "youtu.be" ||
            hostname === "youtube.com" ||
            hostname.endsWith(".youtube.com");

        if (!["http:", "https:"].includes(url.protocol) || !allowedHost) return null;

        let videoId = url.searchParams.get("v");
        if (hostname === "youtu.be") {
            videoId = url.pathname.split("/").filter(Boolean)[0] || null;
        } else if (!videoId) {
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

function makeTempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "mp3-yt-"));
}

function removeDirectory(directory) {
    fs.rm(directory, { recursive: true, force: true }, () => {});
}

function sendDownload(res, filePath, downloadName, tempDirectory) {
    res.setHeader("X-Filename", downloadName);
    res.download(filePath, downloadName, (error) => {
        removeDirectory(tempDirectory);
        if (error && !res.headersSent) {
            res.status(500).json({ error: "No se pudo completar la descarga." });
        }
    });
}

async function createZip(files, zipPath) {
    await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(zipPath);
        const archive = archiver("zip", { zlib: { level: 6 } });

        output.on("close", resolve);
        output.on("error", reject);
        archive.on("error", reject);

        archive.pipe(output);
        for (const file of files) {
            archive.file(file, { name: path.basename(file) });
        }
        archive.finalize().catch(reject);
    });
}

app.post("/download", async (req, res) => {
    const parsed = parseYouTubeUrl(req.body?.url);
    const format = req.body?.format;

    if (!parsed || !parsed.videoId) {
        return res.status(400).json({
            error: "Enlace no válido. Introduce un enlace de vídeo de YouTube."
        });
    }

    if (!["mp3", "mp4", "both"].includes(format)) {
        return res.status(400).json({ error: "Formato de descarga no válido." });
    }

    const videoUrl = "https://www.youtube.com/watch?v=" + encodeURIComponent(parsed.videoId);
    const tempDirectory = makeTempDirectory();

    try {
        const metadata = await ytDlp.execPromise([
            videoUrl, "--no-playlist", "--dump-single-json", "--no-warnings"
        ]);
        const metadataJson = JSON.parse(metadata);
        const title = String(metadataJson.title || "video")
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 150) || "video";

        const basePath = path.join(tempDirectory, title);

        if (format === "both") {
            const mp4File = basePath + ".mp4";
            const mp3File = basePath + ".mp3";
            const zipFile = basePath + ".zip";

            await ytDlp.execPromise([
                videoUrl, "--no-playlist", "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
                "--merge-output-format", "mp4", "-o", mp4File
            ]);
            await ytDlp.execPromise([
                videoUrl, "--no-playlist", "-f", "bestaudio",
                "--extract-audio", "--audio-format", "mp3", "-o", mp3File
            ]);

            await createZip([mp4File, mp3File], zipFile);
            return sendDownload(res, zipFile, title + ".zip", tempDirectory);
        }

        const isMp4 = format === "mp4";
        const filePath = basePath + "." + format;
        const args = isMp4
            ? [videoUrl, "--no-playlist", "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b", "--merge-output-format", "mp4", "-o", filePath]
            : [videoUrl, "--no-playlist", "-f", "bestaudio", "--extract-audio", "--audio-format", "mp3", "-o", filePath];

        await ytDlp.execPromise(args);

        if (!fs.existsSync(filePath)) {
            throw new Error("El archivo descargado no se ha encontrado.");
        }

        return sendDownload(res, filePath, title + "." + format, tempDirectory);
    } catch (error) {
        console.error("Error en /download:", error);
        removeDirectory(tempDirectory);
        if (!res.headersSent) {
            res.status(500).json({ error: "Error al descargar el archivo. Inténtalo de nuevo." });
        }
    }
});

app.post("/download-playlist", async (req, res) => {
    const parsed = parseYouTubeUrl(req.body?.url);

    if (!parsed || !parsed.playlistId) {
        return res.status(400).json({ error: "El enlace no contiene una playlist válida." });
    }

    const tempDirectory = makeTempDirectory();

    try {
        const outputTemplate = path.join(tempDirectory, "%(playlist_index)03d - %(title).150B.%(ext)s");

        await ytDlp.execPromise([
            parsed.url,
            "--yes-playlist",
            "--ignore-errors",
            "--extract-audio",
            "--audio-format", "mp3",
            "-o", outputTemplate
        ]);

        const audioFiles = fs.readdirSync(tempDirectory)
            .filter((name) => name.toLowerCase().endsWith(".mp3"))
            .map((name) => path.join(tempDirectory, name));

        if (audioFiles.length === 0) {
            throw new Error("La playlist no ha generado archivos MP3.");
        }

        const zipFile = path.join(tempDirectory, "playlist-mp3.zip");
        await createZip(audioFiles, zipFile);

        return sendDownload(res, zipFile, "playlist-mp3.zip", tempDirectory);
    } catch (error) {
        console.error("Error en /download-playlist:", error);
        removeDirectory(tempDirectory);
        if (!res.headersSent) {
            res.status(500).json({
                error: "No se ha podido descargar la playlist. Comprueba que sea pública y vuelve a intentarlo."
            });
        }
    }
});

app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
});

app.listen(PORT, "0.0.0.0", () => {
    console.log("Servidor MP3-YT escuchando en el puerto " + PORT);
});
