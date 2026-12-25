import { StayKeyApp, Toaster } from "@stay-key/ui";
import { ThemeProvider } from "next-themes";
import * as React from "react";
import { createRoot } from "react-dom/client";

import { createChromeStayKeyClient } from "./shared/stay-key-client";

import "@stay-key/ui/styles.css";

const root = document.getElementById("root");

if (root) {
  const client = createChromeStayKeyClient();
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
