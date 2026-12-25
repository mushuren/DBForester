; Match the current process token to the interactive shell. In particular, do
; not treat an administrator who supplied UAC credentials as the original user.
; Return $4 = "verified" only after both SID lookups and comparison succeed.
!macro DBForesterTokenUser PROCESS BUFFER END
  System::Call 'advapi32::OpenProcessToken(p ${PROCESS}, i 8, *p .r5) i.r6'
  StrCmp $6 0 ${END}
  System::Call 'advapi32::GetTokenInformation(p r5, i 1, p ${BUFFER}, i 96, *i .r7) i.r6'
  System::Call 'kernel32::CloseHandle(p r5)'
  StrCmp $6 0 ${END}
!macroend

!macro DBForesterData
  LangString DBDataRemoved 2052 "本地用户资料已清除。"
  LangString DBDataRemoved 1033 "Local user data cleared."
  LangString DBCacheRemoved 2052 "软件更新缓存已清除。"
  LangString DBCacheRemoved 1033 "Update cache cleared."
  LangString DBDataIncomplete 2052 "本地用户资料未能完全清除。"
  LangString DBDataIncomplete 1033 "Local user data could not be fully cleared."
  LangString DBCacheIncomplete 2052 "软件更新缓存未能完全清除。"
  LangString DBCacheIncomplete 1033 "The update cache could not be fully cleared."
  LangString DBIdentityFailed 2052 "无法确认发起卸载的 Windows 用户，未清理对应数据。"
  LangString DBIdentityFailed 1033 "Could not verify the Windows user who started the uninstall. The affected data was kept."

  Function un.DBForesterVerifyUser
    StrCpy $4 "unknown"
    System::Call 'user32::GetShellWindow() p.r0'
    StrCmp $0 0 done
    System::Call 'user32::GetWindowThreadProcessId(p r0, *i .r1) i.r2'
    StrCmp $2 0 done
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r1) p.r0'
    StrCmp $0 0 done
    System::Alloc 96
    Pop $1
    System::Alloc 96
    Pop $2
    !insertmacro DBForesterTokenUser r0 r1 release
    !insertmacro DBForesterTokenUser -1 r2 release
    System::Call '*$1(p.r5)'
    System::Call '*$2(p.r6)'
    System::Call 'advapi32::EqualSid(p r5, p r6) i.r7'
    StrCmp $7 0 release
    StrCpy $4 "verified"
    release:
      System::Free $1
      System::Free $2
      System::Call 'kernel32::CloseHandle(p r0)'
    done:
  FunctionEnd

  ; Only the item identifier crosses the UAC boundary. The calling user
  ; resolves both known folders locally. Never accept a path from the caller.
  Function un.DBForesterClearItem
    Push $8
    Call un.DBForesterVerifyUser
    Pop $8
    StrCmp $4 "verified" 0 done
    StrCpy $4 "incomplete"
    !insertmacro DBForesterFolders done
    StrCpy $0 $1
    StrCmp $8 "data" validate
    StrCmp $8 "cache" 0 done
    StrCpy $0 $2
    validate:
      StrCpy $dbTreeError 0
      Call un.DBForesterCheckAncestors
      StrCmp $dbTreeError 0 0 done
      ; The root must be a directory or absent, never an unrelated file.
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r3 ?e'
      Pop $5
      ${If} $3 == -1
        StrCmp $5 2 success
        StrCmp $5 3 success done
      ${EndIf}
      IntOp $3 $3 & 0x410
      StrCmp $3 16 0 done
      StrCpy $dbTreeAction "verify"
      Call un.DBForesterWalk
      StrCmp $dbTreeError 0 0 done
      StrCpy $dbTreeAction "remove"
      Call un.DBForesterWalk
      StrCmp $dbTreeError 0 0 done
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r3 ?e'
      Pop $5
      StrCmp $3 -1 0 done
      StrCmp $5 2 success
      StrCmp $5 3 success done
    success:
      StrCpy $4 "cleared"
    done:
  FunctionEnd

  Function un.DBForesterCleanIfApproved
    Call un.DBForesterCheckOrigin
    StrCmp $4 "interactive" 0 failed
    StrCmp $dbConfirmed 1 0 failed
    IfAbort failed
    ; A partial removal (for example, a locked program file) is not success.
    IfFileExists "$INSTDIR\*.*" failed
    StrCpy $4 "unknown"
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function un.DBForesterClearItem ${UAC_SYNCREGISTERS}
    ${Else}
      Call un.DBForesterClearItem
    ${EndIf}
    Return
    failed:
      StrCpy $4 "incomplete"
  FunctionEnd

  Function un.DBForesterFinish
    StrCpy $dbFinishText "$(MUI_UNTEXT_FINISH_INFO_TEXT)"
    StrCmp $dbConfirmed 1 0 done
    ${If} $dbDeleteData == ${BST_CHECKED}
      StrCpy $8 "data"
      Call un.DBForesterCleanIfApproved
      ${If} $4 == "cleared"
        StrCpy $dbFinishText "$dbFinishText$\r$\n$\r$\n$(DBDataRemoved)"
      ${ElseIf} $4 == "unknown"
        Goto unknown
      ${Else}
        StrCpy $dbFinishText "$dbFinishText$\r$\n$\r$\n$(DBDataIncomplete)"
      ${EndIf}
    ${EndIf}
    ${If} $dbDeleteCache == ${BST_CHECKED}
      StrCpy $8 "cache"
      Call un.DBForesterCleanIfApproved
      ${If} $4 == "cleared"
        StrCpy $dbFinishText "$dbFinishText$\r$\n$\r$\n$(DBCacheRemoved)"
      ${ElseIf} $4 == "unknown"
        Goto unknown
      ${Else}
        StrCpy $dbFinishText "$dbFinishText$\r$\n$\r$\n$(DBCacheIncomplete)"
      ${EndIf}
    ${EndIf}
    Goto done
    unknown:
      StrCpy $dbFinishText "$dbFinishText$\r$\n$\r$\n$(DBIdentityFailed)"
    done:
      StrCpy $dbConfirmed 0
  FunctionEnd
!macroend
