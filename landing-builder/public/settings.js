// The settings page's script (src/settings-page.ts serves the page). It
// reads and saves the store's settings through the app's own server, with a
// session token in each call: in the dashboard's frame, eoUi.sessionToken()
// gives a new one from the dashboard; on its own, the page address's.
// Your server checks it on every call (src/session-token.ts).

const form = document.getElementById("settings");
const save = document.getElementById("save");
const status = document.getElementById("status");
const enabled = form.querySelector('[name="enabled"]');
const message = form.querySelector('[name="welcome_message"]');

async function sessionToken() {
  const ui = window.eoUi;
  if (ui && typeof ui.sessionToken === "function") {
    try {
      return await ui.sessionToken();
    } catch {
      throw new Error("No session token. Open the app's settings again from your store's dashboard.");
    }
  }
  // A kit from before the app bridge (1.0.0): the page address's token.
  return new URLSearchParams(location.search).get("session_token") ?? "";
}

async function callServer(method, settings) {
  const headers = { Authorization: `Bearer ${await sessionToken()}` };
  if (settings !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/settings", {
    method,
    headers,
    body: settings === undefined ? undefined : JSON.stringify(settings),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.message || `The app's server answered ${response.status}.`);
  if (typeof answer.settings !== "object" || answer.settings === null) {
    throw new Error("The app's server sent no settings. Try again in a moment.");
  }
  return answer.settings;
}

function say(text) {
  status.textContent = text;
}

function saved() {
  const ui = window.eoUi;
  // In the dashboard's frame, the toast is the dashboard's.
  if (ui && typeof ui.toast === "function") ui.toast("Saved", { tone: "success" });
  else say("Saved.");
}

function show(settings) {
  enabled.checked = settings.enabled;
  message.value = settings.welcome_message;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  save.loading = true;
  say("");
  try {
    show(await callServer("POST", { enabled: enabled.checked, welcome_message: message.value }));
    saved();
  } catch (err) {
    say(err.message);
  } finally {
    save.loading = false;
  }
});

callServer("GET")
  .then((settings) => {
    show(settings);
    save.disabled = false;
  })
  .catch((err) => say(err.message));
