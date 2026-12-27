// Replay harness: calls the converted functions with the arguments recorded from rStats.js and prints the results.
//
//   replay <trace.jsonl> <out.jsonl> [<trace.jsonl> <out.jsonl> ...]
//
// Each output line corresponds to the input line: {"ret": ...}, {"throw": {"name", "message"}}, {"unsupported": msg}
// (a construct the converter did not translate was reached), {"skip": reason} or {"crash": what}, with "ms" (the wall
// time of the call) when the function was called.
// Built by `node tools/build.mjs replay`; driven by `node tools/replay/run.mjs`.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <fstream>
#include <iostream>
#include <map>
#include <string>

// every new / delete to mimalloc (tools/build.mjs links third_party/mimalloc unless REPLAY_MIMALLOC=0)
#ifdef RSTATS_MIMALLOC
#include <mimalloc-new-delete.h>
#endif

#include "_unity.cpp"
#include "_replay.cpp"

#ifdef _WIN32
#include <windows.h>
// (after windows.h)
#include <dbghelp.h>

// The stack of a thread from a context (function names, and file:line when built with CXXFLAGS_EXTRA="-g -gcodeview")
// on stderr
static void print_stack(CONTEXT ctx, HANDLE thread) {
  HANDLE proc = GetCurrentProcess();
  static bool symInit = false;
  if (!symInit) {
    SymSetOptions(SYMOPT_LOAD_LINES | SYMOPT_UNDNAME | SYMOPT_DEFERRED_LOADS);
    SymInitialize(proc, nullptr, TRUE);
    symInit = true;
  }
  STACKFRAME64 frame = {};
  // (the registers and machine type of the target: x86-64, or ARM64 for a native build on an ARM64 machine)
#if defined(_M_ARM64) || defined(__aarch64__)
  const DWORD machine = IMAGE_FILE_MACHINE_ARM64;
  frame.AddrPC.Offset = ctx.Pc;
  frame.AddrFrame.Offset = ctx.Fp;
  frame.AddrStack.Offset = ctx.Sp;
#else
  const DWORD machine = IMAGE_FILE_MACHINE_AMD64;
  frame.AddrPC.Offset = ctx.Rip;
  frame.AddrFrame.Offset = ctx.Rbp;
  frame.AddrStack.Offset = ctx.Rsp;
#endif
  frame.AddrPC.Mode = AddrModeFlat;
  frame.AddrFrame.Mode = AddrModeFlat;
  frame.AddrStack.Mode = AddrModeFlat;
  for (int i = 0; i < 40; ++i) {
    if (!StackWalk64(machine, proc, thread, &frame, &ctx, nullptr, SymFunctionTableAccess64, SymGetModuleBase64, nullptr)) break;
    if (!frame.AddrPC.Offset) break;
    char buf[sizeof(SYMBOL_INFO) + 1024] = {};
    auto* sym = reinterpret_cast<SYMBOL_INFO*>(buf);
    sym->SizeOfStruct = sizeof(SYMBOL_INFO);
    sym->MaxNameLen = 1023;
    DWORD64 disp = 0;
    std::string name = SymFromAddr(proc, frame.AddrPC.Offset, &disp, sym) ? sym->Name : "?";
    if (name.size() > 160) name = name.substr(0, 160) + "...";
    IMAGEHLP_LINE64 line = {};
    line.SizeOfStruct = sizeof(line);
    DWORD ld = 0;
    // (the address as if loaded at 0x140000000 lets `llvm-symbolizer --obj=build/replay.exe 0x...` give the line when
    // dbghelp cannot)
    unsigned long long rel = frame.AddrPC.Offset - SymGetModuleBase64(proc, frame.AddrPC.Offset) + 0x140000000ULL;
    if (SymGetLineFromAddr64(proc, frame.AddrPC.Offset, &ld, &line)) std::fprintf(stderr, "  #%d 0x%llx %s (%s:%lu)\n", i, rel, name.c_str(), line.FileName, static_cast<unsigned long>(line.LineNumber));
    else std::fprintf(stderr, "  #%d 0x%llx %s\n", i, rel, name.c_str());
  }
  std::fflush(stderr);
}

// An access violation or a stack overflow in a converted function: the stack on stderr, then the process ends as before
static bool g_stackOnThrow = false;
static LONG WINAPI on_crash(EXCEPTION_POINTERS* ep) {
  DWORD code = ep->ExceptionRecord->ExceptionCode;
  if (code == 0xE06D7363 && g_stackOnThrow) {
    // (a C++ exception being thrown: REPLAY_STACK_ON_THROW=1 shows where, for one that carries no location)
    std::fprintf(stderr, "throw:\n");
    print_stack(*ep->ContextRecord, GetCurrentThread());
    return EXCEPTION_CONTINUE_SEARCH;
  }
  if (code != EXCEPTION_ACCESS_VIOLATION && code != EXCEPTION_STACK_OVERFLOW && code != EXCEPTION_ILLEGAL_INSTRUCTION &&
      code != EXCEPTION_INT_DIVIDE_BY_ZERO && code != EXCEPTION_IN_PAGE_ERROR)
    return EXCEPTION_CONTINUE_SEARCH;
  std::fprintf(stderr, "crash: exception 0x%08lx\n", static_cast<unsigned long>(code));
  print_stack(*ep->ContextRecord, GetCurrentThread());
  return EXCEPTION_CONTINUE_SEARCH;
}

// A sampling profiler for a slow function: with REPLAY_SAMPLE_MS=n, a call that has run n ms gets its stack printed
// (header "sample: <ms> ms into <mod/fn>") and again every n ms, so that the frames that keep appearing show where the
// time goes. Build the harness with CXXFLAGS_EXTRA="-g -gcodeview" (a slice: the whole unity does not fit in memory
// with -g) to see file:line.
static std::atomic<bool> g_inCall{false};
static std::string g_callName;
static std::chrono::steady_clock::time_point g_callStart;
static void start_sampler() {
  const char* env = std::getenv("REPLAY_SAMPLE_MS");
  if (!env || !*env) return;
  int ms = std::atoi(env);
  if (ms <= 0) return;
  HANDLE mainThread;
  DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &mainThread, 0, FALSE, DUPLICATE_SAME_ACCESS);
  std::thread([ms, mainThread]() {
    for (;;) {
      std::this_thread::sleep_for(std::chrono::milliseconds(ms));
      if (!g_inCall.load()) continue;
      auto into = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - g_callStart).count();
      if (into < ms) continue;
      if (SuspendThread(mainThread) == static_cast<DWORD>(-1)) continue;
      CONTEXT ctx = {};
      ctx.ContextFlags = CONTEXT_FULL;
      bool ok = GetThreadContext(mainThread, &ctx);
      if (ok) {
        std::fprintf(stderr, "sample: %.0f ms into %s\n", into, g_callName.c_str());
        print_stack(ctx, mainThread);
      }
      ResumeThread(mainThread);
    }
  }).detach();
}
#endif

using js::replay::json;

// (the error of the stub that rStats.js's tests put in place of Float64Array, "Float64Array of <n> entries": the call
// ran against the stub, not the library; tools/replay/run.mjs stubError)
static bool stubbed(const json& rec) {
  if (!rec.contains("throw") || !rec["throw"].is_object() || !rec["throw"].contains("message")) return false;
  const json& m = rec["throw"]["message"];
  if (!m.is_string()) return false;
  const std::string s = m.get<std::string>();
  const std::string pre = "Float64Array of ", post = " entries";
  if (s.size() <= pre.size() + post.size() || s.compare(0, pre.size(), pre) != 0 || s.compare(s.size() - post.size(), post.size(), post) != 0) return false;
  for (std::size_t i = pre.size(); i < s.size() - post.size(); i++)
    if (s[i] < '0' || s[i] > '9') return false;
  return true;
}

int main(int argc, char** argv) {
#ifdef _WIN32
  AddVectoredExceptionHandler(1, on_crash);
  if (const char* e = std::getenv("REPLAY_STACK_ON_THROW")) g_stackOnThrow = *e && *e != '0';
  start_sampler();
#endif
  // Module-level initializers that threw (see js::module_init): reported, the program goes on
  for (const auto& f : js::init_failures()) std::fprintf(stderr, "module init failed: %s\n", f.c_str());
  std::map<std::string, const js::replay::Binding*> byName;
  for (const auto& b : js_replay_bindings) byName[std::string(b.mod) + "/" + b.fn] = &b;
  for (int a = 1; a + 1 < argc; a += 2) {
    std::ifstream in(argv[a]);
    std::ofstream out(argv[a + 1]);
    std::string line;
    while (std::getline(in, line)) {
      if (line.empty()) continue;
      json result;
      try {
        json rec = json::parse(line);
        auto it = byName.find(rec["m"].get<std::string>() + "/" + rec["f"].get<std::string>());
        if (it == byName.end()) {
          result = {{"skip", "no binding"}};
        } else if (stubbed(rec)) {
          result = {{"skip", "recorded against a test's stub"}};
        } else {
          const auto t0 = std::chrono::steady_clock::now();
          auto elapsed_ms = [&]() {
            return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
          };
#ifdef _WIN32
          g_callName = it->first;
          g_callStart = t0;
          g_inCall.store(true);
#endif
          try {
            // (once Math.random / Date.now / crypto was drawn from, the generator state of this process is arbitrary: every
            // later result is nondeterministic too, a seeded generator's included when its seed came from Math.random:
            // a reset per call compared rnorm, rbinom, ... against states they did not have, 2,400 mismatches)
            js::replay::missing_fields().clear();
            js::replay::null_lost() = false;
            js::replay::call_ms() = -1;
            // (called by Set.prototype.forEach, f(x, x, set), as rStats.js's tests of callbacks do: the JS leaves the last
            // two out (`arguments[2] instanceof Set`), and a C++ call does not have them)
            if (json& args = rec["args"]; args.is_array() && args.size() == 3 && js::replay::tagged(args[2], "$set") && args[0] == args[1]) args = json::array({args[0]});
            json ret = it->second->call(rec["args"]);
            // (a call that drew from Math.random: its values cannot be those of V8's generator)
            if (js::Math::random_used()) result = {{"skip", "Math.random"}};
            else result = {{"ret", ret}};
          } catch (const js::Unsupported& e) {
            result = {{"unsupported", e.message}};
          } catch (const js::Error& e) {
            result = {{"throw", {{"name", e.name}, {"message", e.message}}}};
          } catch (const json::exception& e) {
            // (an argument of another shape than its C++ type, the Map a forEach passes third: the call never ran)
            result = {{"unsupported", std::string("replay: argument of another type: ") + e.what()}};
          } catch (const std::exception& e) {
            result = {{"crash", e.what()}};
          }
#ifdef _WIN32
          g_inCall.store(false);
#endif
          // (an error after a draw from Math.random that is not the recorded one is as arbitrary as a value: ciCoords
          // with bestPolicy "stop" throws when a bootstrap replicate has two best thresholds. The recorded error itself
          // stays compared: the input checks of rnorm, rgamma ... after an earlier call drew)
          if (result.contains("throw") && js::Math::random_used()) {
            const auto& t = result["throw"];
            const bool recorded = rec.contains("throw") && rec["throw"].value("name", "") == t.value("name", "") &&
                                  rec["throw"].value("message", "") == t.value("message", "");
            if (!recorded) result = {{"skip", "Math.random"}};
          }
          // (the call alone when the binding timed it, else the whole: decoding and encoding included)
          result["ms"] = js::replay::call_ms() >= 0 ? js::replay::call_ms() : elapsed_ms();
          // (an argument without a required field: the call may be a test of the JS's own check of it)
          if (!js::replay::missing_fields().empty()) result["inputGap"] = js::replay::missing_fields();
          if (js::replay::null_lost()) result["nullLost"] = true;
        }
      } catch (const std::exception& e) {
        result = {{"skip", std::string("bad trace line: ") + e.what()}};
      }
      out << result.dump() << std::endl;  // (flushed: a later call may never return)
    }
  }
  return 0;
}
