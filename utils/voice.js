// SONIQ voice mic — Groq Whisper proxy logic (pure, testable).
//
// WHY PROXY: SONIQ is a public app. A Groq key embedded in the APK
// can be extracted by anyone and the owner's free quota
// (2,000 requests/day) would burn in hours. So the key lives ONLY
// in the Render env (GROQ_API_KEY), the app sends recorded audio
// here with its SONIQ login token, and this module forwards it to
// Groq. The key is never logged and never sent to the app.
"use strict";

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions";
const MODEL = "whisper-large-v3-turbo";
const LANGUAGE = "hi"; // auto-detect mangles Hinglish; hi is most accurate
const PROMPT =
  "Ye Hinglish music command hai. App ka naam SONIQ hai. " +
  "Jaise: gaana chalao, gaana roko, pause karo, agla gaana, " +
  "pichla gaana, volume badhao, volume kam karo, " +
  "Tum Hi Ho chalao, Kesariya gaana bajao, Arijit Singh ke gaane chalao.";
const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // ~2MB cap (5s AAC is ~15KB)
const MIN_AUDIO_BYTES = 800;
const GLOBAL_DAILY_CAP = 1800; // stay under Groq free 2,000/day
const GROQ_TIMEOUT_MS = 25000;

/** Extract the audio buffer from a request body.
 *  Accepts multipart/form-data with a "file" part (what the app
 *  sends) or a raw audio body. Returns Buffer or null. */
function extractAudio(body, contentType) {
  if (!body || !Buffer.isBuffer(body) || body.length === 0) return null;
  const ct = String(contentType || "");
  if (!ct.includes("multipart/form-data")) return body;
  const m = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/);
  if (!m) return null;
  const boundary = Buffer.from("--" + (m[1] || m[2]).trim());
  let idx = body.indexOf(boundary);
  while (idx >= 0) {
    const headerEnd = body.indexOf("\r\n\r\n", idx);
    if (headerEnd < 0) return null;
    const headers = body.slice(idx, headerEnd).toString("latin1");
    const dataStart = headerEnd + 4;
    const next = body.indexOf(boundary, dataStart);
    if (next < 0) return null;
    if (/name="file"/.test(headers)) {
      // part data ends with CRLF before the next boundary
      let dataEnd = next;
      if (dataEnd >= 2 && body[dataEnd - 2] === 13 && body[dataEnd - 1] === 10) dataEnd -= 2;
      return body.slice(dataStart, dataEnd);
    }
    idx = next;
  }
  return null;
}

/** Global daily guard so a burst of users cannot burn the whole
 *  free Groq quota. In-memory (resets on deploy — acceptable). */
function makeDailyGuard(cap) {
  let day = "";
  let count = 0;
  return {
    tryAcquire(now) {
      const d = new Date(now || Date.now()).toISOString().slice(0, 10);
      if (d !== day) { day = d; count = 0; }
      if (count >= cap) return false;
      count++;
      return true;
    },
    count() { return count; },
  };
}

/**
 * Transcribe one audio buffer via Groq.
 * deps: { apiKey, fetchFn } — fetchFn injectable for tests.
 * Returns { status, body } ready to send as JSON.
 */
async function transcribe(audio, deps) {
  const apiKey = deps && deps.apiKey;
  if (!apiKey) {
    return { status: 503, body: { code: "voice_not_configured", message: "Voice service not configured" } };
  }
  if (!audio || audio.length < MIN_AUDIO_BYTES) {
    return { status: 400, body: { code: "audio_too_small", message: "Audio too short" } };
  }
  if (audio.length > MAX_AUDIO_BYTES) {
    return { status: 413, body: { code: "audio_too_large", message: "Audio too large" } };
  }
  const fetchFn = (deps && deps.fetchFn) || globalThis.fetch;
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/mp4" }), "voice.m4a");
  form.append("model", MODEL);
  form.append("language", LANGUAGE);
  form.append("prompt", PROMPT);
  form.append("response_format", "json");
  form.append("temperature", "0");
  let resp;
  try {
    resp = await fetchFn(GROQ_ENDPOINT, {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey },
      body: form,
      signal: AbortSignal.timeout(GROQ_TIMEOUT_MS),
    });
  } catch (e) {
    return { status: 502, body: { code: "voice_failed", message: "Voice service unreachable" } };
  }
  if (resp.status === 429) {
    return { status: 429, body: { code: "voice_busy", message: "Voice busy, try again in a bit" } };
  }
  if (!resp.ok) {
    // Never echo Groq's error body (could contain account details).
    return { status: 502, body: { code: "voice_failed", message: "Voice transcription failed" } };
  }
  let data;
  try { data = await resp.json(); } catch (e) { data = null; }
  const text = data && typeof data.text === "string" ? data.text.trim() : "";
  return { status: 200, body: { text } };
}

module.exports = {
  GROQ_ENDPOINT, MODEL, LANGUAGE, PROMPT,
  MAX_AUDIO_BYTES, MIN_AUDIO_BYTES, GLOBAL_DAILY_CAP,
  extractAudio, makeDailyGuard, transcribe,
};
