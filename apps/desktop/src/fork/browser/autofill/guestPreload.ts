// @effect-diagnostics globalTimers:off - A guest preload runs in the page, outside any Effect runtime.
import { ipcRenderer } from "electron";

import { installAutofill } from "./autofillUi.ts";
import { SLP_AUTOFILL_GUEST_CHANNELS } from "./guestChannels.ts";

installAutofill({
  document,
  location: window.location,
  transport: {
    query: (origin) => ipcRenderer.invoke(SLP_AUTOFILL_GUEST_CHANNELS.query, { origin }),
    fill: (origin, credentialId) =>
      ipcRenderer.invoke(SLP_AUTOFILL_GUEST_CHANNELS.fill, { origin, credentialId }),
    submitted: (payload) => ipcRenderer.send(SLP_AUTOFILL_GUEST_CHANNELS.submitted, payload),
  },
});
