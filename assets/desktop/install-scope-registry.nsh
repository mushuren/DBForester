; installUtil.nsh expands customUnInstallCheck immediately before defining
; uninstallOldVersion. Narrow its registry reads to the validated target.
; The stock second HKCU pass must not remove a historical copy, or run the
; credentials provider's uninstaller. A real migration runs as the initiator.
!macroundef readReg
!macro readReg VAR ROOT_KEY SUB_KEY NAME
  StrCpy "${VAR}" ""
  ${If} "${ROOT_KEY}" == "SHELL_CONTEXT"
    !if "${NAME}" == "UninstallString"
      Call DBForesterPlanOverwrite
      ${If} $dbPreviousRoot != ""
        StrCpy "${VAR}" '"$dbPreviousRoot\${UNINSTALL_FILENAME}"'
      ${EndIf}
    !else if "${NAME}" == "InstallLocation"
      StrCpy "${VAR}" $dbPreviousRoot
    !else if "${NAME}" == "KeepShortcuts"
      ReadRegStr "${VAR}" SHELL_CONTEXT "${SUB_KEY}" "${NAME}"
    !else
      !error "Review changed electron-builder uninstall registry contract"
    !endif
  ${EndIf}
!macroend
