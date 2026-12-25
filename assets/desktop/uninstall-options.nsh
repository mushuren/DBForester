; Reuse the MUI welcome page (including the stock artwork and heading).
; A choice only exists while this wizard is alive. Never read it from argv,
; the registry, a file, or a checkbox left over from the previous visit.
Var dbDataBox
Var dbCacheBox
Var dbDeleteData
Var dbDeleteCache
Var dbConfirmed
Var dbFinishText

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.DBForesterWelcomePre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.DBForesterShowOptions
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.DBForesterReadOptions
  !insertmacro MUI_UNPAGE_WELCOME
!macroend

!macro customUninstallPage
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.DBForesterFinish
  !define MUI_FINISHPAGE_TEXT "$dbFinishText"
!macroend

!macro DBForesterLabel X Y W H TEXT
  ${NSD_CreateLabel} ${X}u ${Y}u ${W}u ${H}u "$(${TEXT})"
  Pop $0
  SetCtlColors $0 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
!macroend

!macro DBForesterOptions
  LangString DBRemoveIntro 2052 "此向导将从您的计算机中移除 DBForester。"
  LangString DBRemoveIntro 1033 "This wizard will remove DBForester from your computer."
  LangString DBRemoveData 2052 "同时删除本地用户资料(&D)"
  LangString DBRemoveData 1033 "Also &delete local user data"
  LangString DBRemoveDataDetails 2052 "包括账号、连接配置、查询历史、任务记录及应用设置等，删除后不可恢复。"
  LangString DBRemoveDataDetails 1033 "Accounts, connections, query history, tasks and settings will be permanently deleted."
  LangString DBRemoveCache 2052 "同时清除软件更新缓存(&C)"
  LangString DBRemoveCache 1033 "Also &clear the update cache"
  LangString DBRemoveCacheDetails 2052 "包括已下载的更新安装包及相关缓存文件。"
  LangString DBRemoveCacheDetails 1033 "Includes downloaded updates and related cache files."
  LangString DBRemoveNotice 2052 "以上操作不会影响 MongoDB 服务器中的数据。"
  LangString DBRemoveNotice 1033 "Data on MongoDB servers will not be affected."

  ; The entry points are the executable itself and the two Windows uninstall
  ; registrations. The allowlist excludes /S, /KEEP_APP_DATA, --updated,
  ; --keep-shortcuts and unrecognized calls, even if not marked silent.
  Function un.DBForesterOrigin
    StrCpy $4 ""
    IfSilent done
    ${GetParameters} $R0
    StrCmp $R0 "" allow
    StrCmp $R0 "/currentuser" allow
    StrCmp $R0 "/allusers" allow done
    allow:
      StrCpy $4 "interactive"
      StrCpy $5 $dbConfirmed
      StrCpy $6 $dbDeleteData
      StrCpy $7 $dbDeleteCache
    done:
  FunctionEnd

  Function un.DBForesterCheckOrigin
    StrCpy $4 ""
    IfSilent done
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function un.DBForesterOrigin ${UAC_SYNCREGISTERS}
    ${Else}
      Call un.DBForesterOrigin
    ${EndIf}
    done:
  FunctionEnd

  Function un.DBForesterWelcomePre
    StrCpy $dbDeleteData 0
    StrCpy $dbDeleteCache 0
    StrCpy $dbConfirmed 0
    StrCpy $dbDataBox ""
    StrCpy $dbCacheBox ""
    Call un.DBForesterCheckOrigin
    ; In a dual install the user can select the machine copy after the welcome
    ; page. Only a UAC child may reuse that same wizard's completed page.
    ${If} $4 == "interactive"
    ${AndIf} $5 == 1
    ${AndIf} ${UAC_IsInnerInstance}
      StrCpy $dbDeleteData $6
      StrCpy $dbDeleteCache $7
      StrCpy $dbConfirmed 1
      Abort
    ${EndIf}
  FunctionEnd

  Function un.DBForesterShowOptions
    Call un.DBForesterCheckOrigin
    StrCmp $4 "interactive" 0 done
    ShowWindow $mui.WelcomePage.Text ${SW_HIDE}
    !insertmacro DBForesterLabel 120 45 195 22 DBRemoveIntro
    ${NSD_CreateCheckbox} 120u 71u 195u 13u "$(DBRemoveData)"
    Pop $dbDataBox
    SetCtlColors $dbDataBox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${NSD_Uncheck} $dbDataBox
    !insertmacro DBForesterLabel 132 86 183 28 DBRemoveDataDetails
    ${NSD_CreateCheckbox} 120u 117u 195u 13u "$(DBRemoveCache)"
    Pop $dbCacheBox
    SetCtlColors $dbCacheBox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${NSD_Uncheck} $dbCacheBox
    !insertmacro DBForesterLabel 132 132 183 24 DBRemoveCacheDetails
    !insertmacro DBForesterLabel 120 163 195 23 DBRemoveNotice
    ; When both copies are present the following scope selection is still Next.
    ${If} $hasPerUserInstallation != "1"
    ${OrIf} $hasPerMachineInstallation != "1"
      ${NSD_SetText} $mui.Button.Next "$(^UninstallBtn)"
    ${EndIf}
    done:
  FunctionEnd

  Function un.DBForesterReadOptions
    Call un.DBForesterCheckOrigin
    StrCmp $4 "interactive" 0 done
    StrCmp $dbDataBox "" done
    StrCmp $dbCacheBox "" done
    ${NSD_GetState} $dbDataBox $dbDeleteData
    ${NSD_GetState} $dbCacheBox $dbDeleteCache
    StrCpy $dbConfirmed 1
    done:
  FunctionEnd
!macroend
