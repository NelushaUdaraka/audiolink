; Extra steps for the AudioLink setup wizard.
;
; When AudioLink is already installed, setup asks once whether to update it.
; "Yes" updates it in place without the wizard and opens AudioLink again.

!ifndef BUILD_UNINSTALLER
  Var updateExisting

  !macro customInit
    StrCpy $updateExisting "0"
    ; An installation for all users needs the wizard to ask for administrator rights.
    ${ifNot} ${Silent}
    ${andIfNot} ${isUpdated}
    ${andIf} $hasPerUserInstallation == "1"
    ${andIf} $hasPerMachineInstallation == "0"
      ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      ${if} $R0 != ""
        MessageBox MB_YESNO|MB_ICONQUESTION "${PRODUCT_NAME} $R0 is already installed. Update it to version ${VERSION}?$\r$\n$\r$\n${PRODUCT_NAME} closes, updates and opens again." IDYES updateInPlace
        Quit
        updateInPlace:
        StrCpy $updateExisting "1"
        SetSilent silent
      ${endIf}
    ${endIf}
  !macroend

  !macro customInstall
    ${if} $updateExisting == "1"
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    ${endIf}
  !macroend
!else
  !macro customUnInstall
    ; An update also runs the uninstaller, and then the choice to start with Windows stays.
    ${ifNot} ${isUpdated}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "electron.app.${PRODUCT_NAME}"
    ${endIf}
  !macroend
!endif
