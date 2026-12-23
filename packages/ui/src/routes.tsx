import * as React from "react";
import { Navigate, Route, Routes } from "react-router";

import { useSessionRegion } from "./hooks/use-session-region";
import { panelPaths, regionHomePath } from "./paths";
import { ConnectDesktopScreen } from "./screens/connect-desktop-screen";
import { HomeScreen } from "./screens/home-screen";
import { RecoverScreen } from "./screens/recover-screen";
import { RecoveryQuestionScreen } from "./screens/recovery-question-screen";
import { ResetPinScreen } from "./screens/reset-pin-screen";
import { SettingsAboutScreen } from "./screens/settings-about-screen";
import { SettingsClipboardScreen } from "./screens/settings-clipboard-screen";
import { SettingsHubScreen } from "./screens/settings-hub-screen";
import { SettingsPairingScreen } from "./screens/settings-pairing-screen";
import { SettingsRecoveryScreen } from "./screens/settings-recovery-screen";
import { SettingsResetScreen } from "./screens/settings-reset-screen";
import { SettingsSecurityScreen } from "./screens/settings-security-screen";
import { SettingsShortcutsScreen } from "./screens/settings-shortcuts-screen";
import { SetupPinScreen } from "./screens/setup-pin-screen";
import { UnlockScreen } from "./screens/unlock-screen";
import { WelcomeScreen } from "./screens/welcome-screen";
import { useStayKeyClient, useStayKeyState } from "./state";

import type { SessionRegion } from "./paths";

function RegionScreen({ region, children }: { region: SessionRegion; children: React.ReactNode }) {
  const actual = useSessionRegion();
  if (actual !== region) {
    return <Navigate to={regionHomePath(actual)} replace />;
  }
  return children;
}

function RegionFallback() {
  const region = useSessionRegion();
  return <Navigate to={regionHomePath(region)} replace />;
}

function gated(region: SessionRegion, element: React.ReactElement) {
  return <RegionScreen region={region}>{element}</RegionScreen>;
}

function PairingRoute() {
  const region = useSessionRegion();
  const migrationAuthorized = useStayKeyState((state) => state.migrationAuthorized);
  if (region === "app" || (region === "setup" && migrationAuthorized)) {
    return <SettingsPairingScreen />;
  }
  return <Navigate to={regionHomePath(region)} replace />;
}

function ShortcutsRoute() {
  const client = useStayKeyClient();
  const region = useSessionRegion();
  if (region !== "app") {
    return <Navigate to={regionHomePath(region)} replace />;
  }
  if (client.getSnapshot().appInfo.supportsShortcuts) {
    return <SettingsShortcutsScreen />;
  }
  return <Navigate to={panelPaths.settings} replace />;
}

export function PanelRoutes() {
  return (
    <Routes>
      <Route path={panelPaths.connect} element={gated("connect", <ConnectDesktopScreen />)} />
      <Route path={panelPaths.welcome} element={gated("setup", <WelcomeScreen />)} />
      <Route path={panelPaths.setupPin} element={gated("setup", <SetupPinScreen />)} />
      <Route path={panelPaths.setupRecovery} element={gated("setup", <RecoveryQuestionScreen />)} />
      <Route path={panelPaths.unlock} element={gated("locked", <UnlockScreen />)} />
      <Route path={panelPaths.recover} element={gated("locked", <RecoverScreen />)} />
      <Route path={panelPaths.reset} element={gated("app", <ResetPinScreen />)} />
      <Route path={panelPaths.home} element={gated("app", <HomeScreen />)} />
      <Route path={panelPaths.settings} element={gated("app", <SettingsHubScreen />)} />
      <Route
        path={panelPaths.settingsSecurity}
        element={gated("app", <SettingsSecurityScreen />)}
      />
      <Route
        path={panelPaths.settingsClipboard}
        element={gated("app", <SettingsClipboardScreen />)}
      />
      <Route path={panelPaths.settingsShortcuts} element={<ShortcutsRoute />} />
      <Route path={panelPaths.settingsAbout} element={gated("app", <SettingsAboutScreen />)} />
      <Route
        path={panelPaths.settingsRecovery}
        element={gated("app", <SettingsRecoveryScreen />)}
      />
      <Route path={panelPaths.settingsReset} element={gated("app", <SettingsResetScreen />)} />
      <Route path={panelPaths.settingsPairing} element={<PairingRoute />} />
      <Route path="*" element={<RegionFallback />} />
    </Routes>
  );
}
