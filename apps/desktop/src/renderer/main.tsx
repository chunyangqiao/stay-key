import * as React from "react";
import { createRoot } from "react-dom/client";

import { ThemeProvider } from "next-themes";

import { StayKeyApp, Toaster } from "@stay-key/ui";
import { createDesktopStayKeyClient } from "./stay-key-client";
import "@stay-key/ui/styles.css";

const root = document.getElementById("root");

if (root) {
  const client = createDesktopStayKeyClient(window.stayKey);
  createRoot(root).render(
    <React.StrictMode>
      <ThemeProvider
        attribute="data-theme"
        defaultTheme="system"
        enableSystem
        storageKey="stay-key.theme"
      >
        <StayKeyApp client={client} />
        <Toaster />
      </ThemeProvider>
    </React.StrictMode>,
  );
}
