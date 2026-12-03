import * as React from "react";
import { Navigate, Route, Routes } from "react-router";

import { panelPaths, regionHomePath, sessionRegion, type SessionRegion } from "./paths";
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
import { SetupPinScreen } from "./screens/setup-pin-screen";
import { UnlockScreen } from "./screens/unlock-screen";
import { WelcomeScreen } from "./screens/welcome-screen";
import { useStayKeyState } from "./state";

function RegionScreen({ region, children }: { region: SessionRegion; children: React.ReactNode }) {
  const sync = useStayKeyState((state) => state.sync.status);
  const hasVault = useStayKeyState((state) => state.hasVault);
  const unlocked = useStayKeyState((state) => state.unlocked);
  const actual = sessionRegion(sync, hasVault, unlocked);
  if (actual !== region) {
    return <Navigate to={regionHomePath(actual)} replace />;
  }
  return children;
}

function RegionFallback() {
  const sync = useStayKeyState((state) => state.sync.status);
  const hasVault = useStayKeyState((state) => state.hasVault);
  const unlocked = useStayKeyState((state) => state.unlocked);
  return <Navigate to={regionHomePath(sessionRegion(sync, hasVault, unlocked))} replace />;
}

function gated(region: SessionRegion, element: React.ReactElement) {
  return <RegionScreen region={region}>{element}</RegionScreen>;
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
      <Route path={panelPaths.settingsAbout} element={gated("app", <SettingsAboutScreen />)} />
      <Route
        path={panelPaths.settingsRecovery}
        element={gated("app", <SettingsRecoveryScreen />)}
      />
      <Route path={panelPaths.settingsReset} element={gated("app", <SettingsResetScreen />)} />
      <Route path={panelPaths.settingsPairing} element={gated("app", <SettingsPairingScreen />)} />
      <Route path="*" element={<RegionFallback />} />
    </Routes>
  );
}
