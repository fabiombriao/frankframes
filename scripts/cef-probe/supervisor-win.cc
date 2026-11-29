// FrankFrames — proprietário. Ver LICENSE na raiz.
#include <windows.h>
#include <cstdio>
#include <string>

static DWORD WINAPI watch_stdin(void* event) {
  char byte;
  DWORD read;
  ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &read, nullptr);
  SetEvent(static_cast<HANDLE>(event));
  return 0;
}

int wmain() {
  // A cauda é preservada exatamente como foi citada pelo criador do processo.
  const wchar_t* command = GetCommandLineW();
  if (*command == L'"') { ++command; while (*command && *command != L'"') ++command; if (*command) ++command; }
  else while (*command && *command != L' ') ++command;
  while (*command == L' ') ++command;
  if (!*command) { std::fprintf(stderr, "supervisor: executável ausente\n"); return 125; }
  std::wstring child_command(command);
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    std::fprintf(stderr, "supervisor: não foi possível criar job (%lu)\n", GetLastError()); return 125;
  }
  STARTUPINFOW startup{}; startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  for (HANDLE stream : {startup.hStdInput, startup.hStdOutput, startup.hStdError}) {
    if (!SetHandleInformation(stream, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) {
      std::fprintf(stderr, "supervisor: falha ao compartilhar pipe (%lu)\n", GetLastError()); CloseHandle(job); return 125;
    }
  }
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(nullptr, child_command.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED | CREATE_NO_WINDOW, nullptr, nullptr, &startup, &child)) {
    std::fprintf(stderr, "supervisor: CreateProcess falhou (%lu)\n", GetLastError()); CloseHandle(job); return 125;
  }
  if (!AssignProcessToJobObject(job, child.hProcess)) {
    std::fprintf(stderr, "supervisor: AssignProcessToJobObject falhou (%lu)\n", GetLastError());
    TerminateProcess(child.hProcess, 125); WaitForSingleObject(child.hProcess, 5000);
    CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); return 125;
  }
  HANDLE cancel = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HANDLE watcher = cancel ? CreateThread(nullptr, 0, watch_stdin, cancel, 0, nullptr) : nullptr;
  if (!watcher || ResumeThread(child.hThread) == static_cast<DWORD>(-1)) {
    std::fprintf(stderr, "supervisor: falha ao iniciar monitor (%lu)\n", GetLastError());
    TerminateJobObject(job, 125); WaitForSingleObject(child.hProcess, 5000);
    CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); return 125;
  }
  HANDLE waits[] = {child.hProcess, cancel};
  DWORD wait = WaitForMultipleObjects(2, waits, FALSE, INFINITE);
  DWORD exit_code = wait == WAIT_OBJECT_0 + 1 ? 124 : 125;
  if (wait == WAIT_OBJECT_0) GetExitCodeProcess(child.hProcess, &exit_code);
  if (!TerminateJobObject(job, 125)) { std::fprintf(stderr, "supervisor: falha ao encerrar job (%lu)\n", GetLastError()); exit_code = 125; }
  // A contagem do job não substitui o sinal de término do processo e o fechamento de seus handles.
  if (WaitForSingleObject(child.hProcess, 5000) != WAIT_OBJECT_0) {
    std::fprintf(stderr, "supervisor: falha ao aguardar processo (%lu)\n", GetLastError()); exit_code = 125;
  }
  // TerminateJobObject é assíncrono: só devolvemos o controle após o último processo sair.
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info{};
  const ULONGLONG deadline = GetTickCount64() + 5000;
  bool confirmed = false;
  for (;;) {
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &info, sizeof(info), nullptr)) {
      std::fprintf(stderr, "supervisor: falha ao consultar job (%lu)\n", GetLastError()); exit_code = 125; break;
    }
    if (!info.ActiveProcesses) { confirmed = true; break; }
    if (GetTickCount64() >= deadline) { std::fprintf(stderr, "supervisor: prazo de encerramento do job esgotado\n"); exit_code = 125; break; }
    Sleep(10);
  }
  if (confirmed && WaitForSingleObject(child.hProcess, 0) == WAIT_OBJECT_0 && exit_code != 125)
    std::fprintf(stderr, "FF_CEF_JOB_TERMINATED_V1\n");
  CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job);
  // O monitor pode estar bloqueado no pipe; o processo terminará imediatamente.
  return static_cast<int>(exit_code);
}
