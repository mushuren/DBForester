; $0 is a child of a checked known folder, or the registered installation.
; "inspect" never requests delete access. It guards the stock recursive --updated
; move against junctions, including when the old uninstaller predates this hook.
; "verify" checks the entire chosen tree before the first deletion. "remove"
; repeats the checks and removes only the exact object held by each open handle.
Var dbTreeAction
Var dbTreeError

!macro DBForesterTree PREFIX
  Function ${PREFIX}DBForesterWalk
    System::Store S
    StrLen $1 $0
    IntCmp $1 257 fail 0 fail
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
    Pop $2
    ${If} $1 == -1
      StrCmp $2 2 done
      StrCmp $2 3 done fail
    ${EndIf}
    IntOp $2 $1 & 0x400
    StrCmp $2 0 0 fail
    IntOp $1 $1 & 0x10
    StrCpy $2 0x80 ; FILE_READ_ATTRIBUTES
    !ifdef BUILD_UNINSTALLER
      ${If} $dbTreeAction != "inspect"
        StrCpy $2 0x10080 ; DELETE | FILE_READ_ATTRIBUTES
      ${EndIf}
    !endif
    ; Pin directories while walking. Never follow a reparse point, even if an
    ; entry was replaced between enumeration and CreateFile.
    StrCpy $3 3
    ${If} $1 == 0
      StrCmp $dbTreeAction "inspect" done
      StrCpy $3 7
    ${EndIf}
    System::Call 'kernel32::CreateFileW(w r0, i r2, i r3, p 0, i 3, i 0x2200000, p 0) p.r4'
    StrCmp $4 -1 fail
    System::Alloc 8
    Pop $5
    System::Call 'kernel32::GetFileInformationByHandleEx(p r4, i 9, p r5, i 8) i.r2'
    System::Call '*$5(i.r3)'
    System::Free $5
    StrCmp $2 0 failedOpen
    !ifdef BUILD_UNINSTALLER
      ${If} $dbTreeAction != "inspect"
      ${AndIf} $1 == 0
        IntOp $6 $3 & 1
        StrCmp $6 0 0 failedOpen ; read-only file
      ${EndIf}
    !endif
    IntOp $3 $3 & 0x410
    StrCmp $1 $3 0 failedOpen
    StrCmp $1 0 dispose

    ; WIN32_FIND_DATAW holds a 260-character name starting at byte 44.
    System::Alloc 592
    Pop $5
    StrCpy $6 "$0\*"
    System::Call 'kernel32::FindFirstFileW(w r6, p r5) p.r7 ?e'
    Pop $8
    StrCmp $7 -1 0 child
    System::Free $5
    StrCmp $8 2 dispose failedOpen
    child:
      IntOp $8 $5 + 44
      System::Call '*$8(&w260.r9)'
      StrCmp $9 "." next
      StrCmp $9 ".." next
      StrCpy $8 $9 1 -1
      StrCmp $8 "." invalid
      StrCmp $8 " " invalid
      Push $0
      StrCpy $0 "$0\$9"
      Call ${PREFIX}DBForesterWalk
      Pop $0
      StrCmp $dbTreeError 1 endSearch
    next:
      System::Call 'kernel32::FindNextFileW(p r7, p r5) i.r8 ?e'
      Pop $9
      StrCmp $8 0 0 child
      StrCmp $9 18 endSearch ; ERROR_NO_MORE_FILES
    invalid:
      StrCpy $dbTreeError 1
    endSearch:
      System::Call 'kernel32::FindClose(p r7)'
      System::Free $5
      StrCmp $dbTreeError 1 close
    dispose:
      !ifdef BUILD_UNINSTALLER
        ${If} $dbTreeAction == "remove"
          ; FileDispositionInfo, not MOVEFILE_DELAY_UNTIL_REBOOT.
          System::Call 'kernel32::SetFileInformationByHandle(p r4, i 4, *i 1, i 4) i.r3'
          StrCmp $3 0 failedOpen
        ${EndIf}
      !endif
      Goto close
    failedOpen:
      StrCpy $dbTreeError 1
    close:
      System::Call 'kernel32::CloseHandle(p r4)'
      Goto done
    fail:
      StrCpy $dbTreeError 1
    done:
      System::Store L
  FunctionEnd
!macroend
