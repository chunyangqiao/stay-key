import * as React from "react";
import { createRoot } from "react-dom/client";

import { ThemeProvider } from "next-themes";

import { StayKeyApp, Toaster } from "@stay-key/ui";
import { createLastPagePreference } from "./last-page";
import { createDesktopStayKeyClient } from "./stay-key-client";
import "@stay-key/ui/styles.css";

const root = document.getElementById("root");

if (root) {
  const client = createDesktopStayKeyClient(window.stayKey);
  const lastPage = createLastPagePreference(window.stayKey);
  void lastPage.load().then(() => {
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
  });
}
