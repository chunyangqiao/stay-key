import { StayKeyApp, Toaster } from "@stay-key/ui";
import { ThemeProvider } from "next-themes";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { createLastPagePreference } from "./last-page";
import { createDesktopStayKeyClient } from "./stay-key-client";

import "@stay-key/ui/styles.css";

const root = document.getElementById("root");

async function mount(root: HTMLElement) {
  const client = createDesktopStayKeyClient(window.stayKey);
  const lastPage = createLastPagePreference(window.stayKey);
  await lastPage.load();
  lastPage.restoreOnUnlock(client);
  createRoot(root).render(
    <React.StrictMode>
      <ThemeProvider
        attribute="data-theme"
        defaultTheme="system"
        enableSystem
        storageKey="stay-key.theme"
      >
        <StayKeyApp client={client} onAppPathChange={lastPage.onAppPathChange} />
        <Toaster />
      </ThemeProvider>
    </React.StrictMode>,
  );
}

if (root) {
  void mount(root);
}
