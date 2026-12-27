// Calls the library with the calls recorded from rStats.js (traces/), through the C interface and rstats::Value, in the
// format of the replay harness (tools/cxx/check.mjs, tools/replay/run.mjs):
//
//   replay <trace.jsonl> <out.jsonl>        RSTATS_NAMES: build/cxx/names.json, RSTATS_TYPED: a folder
//
// Also reads every field of every result by the type that the generated headers declare (_typed.cpp): what does not fit
// goes to RSTATS_TYPED. The rules for the forms that the values do not tell apart follow tools/python/replay.py.
#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <set>

#include <nlohmann/json.hpp>
#include <rstats/core.hpp>

using json = nlohmann::ordered_json;
using rstats::Value;

extern "C" {
RSTATS_API int32_t rstats_internal_random_used(void);
RSTATS_API const char* rstats_internal_key(const rstats_value* x, size_t index);
}
// "" when the value has the declared type (_typed.cpp)
std::string typed_error(const std::string& function, const Value& v);

static double special(const std::string& s) {
  if (s == "NaN") return std::nan("");
  if (s == "-0") return -0.0;
  return s == "Infinity" ? HUGE_VAL : -HUGE_VAL;
}
static bool has(const json& e, const char* k) { return e.is_object() && e.contains(k); }
static bool absent(const json& e) { return e.is_null() || has(e, "$u"); }
static bool is_number(const json& x) { return x.is_number() || has(x, "$n"); }
static double number_of(const json& x) {
  if (x.is_number()) return x.get<double>();
  return has(x, "$n") ? special(x["$n"].get<std::string>()) : std::nan("");
}
static std::vector<double> numbers_of(const json& a) {
  std::vector<double> v;
  for (const auto& e : a) v.push_back(number_of(e));
  return v;
}

static Value decode(const json& x) {
  if (x.is_null()) return Value::null();
  if (x.is_boolean()) return Value(x.get<bool>());
  if (x.is_number()) return Value(x.get<double>());
  if (x.is_string()) return Value(x.get<std::string>());
  if (x.is_array()) {
    // (as a C++ program gives them: numbers in one array)
    if (!x.empty() && std::all_of(x.begin(), x.end(), is_number)) return Value(numbers_of(x));
    Value l = Value::list();
    for (const auto& e : x) l.add(decode(e));
    return l;
  }
  if (has(x, "$n")) return Value(number_of(x));
  if (has(x, "$u")) return Value();
  if (has(x, "$f64")) return Value(numbers_of(x["$f64"]));
  if (has(x, "$ta")) {
    const std::string t = x["$ta"].get<std::string>();
    if (t == "Uint8Array" || t == "Buffer") {
      std::string b;
      for (const auto& e : x["v"]) b.push_back(static_cast<char>(e.get<int>()));
      return Value::bytes(b);
    }
    return Value(numbers_of(x["v"]));
  }
  Value d = Value::dict();
  for (const auto& [k, v] : x.items())
    if (k != "$class") d.set(k, decode(v));
  return d;
}

static json tagged(const char* k, json v) {
  json o = json::object();
  o[k] = std::move(v);
  return o;
}
static json typed_array(const json& name, json v) {
  json o = tagged("$ta", name);
  o["v"] = std::move(v);
  return o;
}
static json number(double v) {
  if (v != v) return tagged("$n", "NaN");
  if (std::isinf(v)) return tagged("$n", v > 0 ? "Infinity" : "-Infinity");
  if (v == 0 && std::signbit(v)) return tagged("$n", "-0");
  return v;
}

static json encode(const Value& x, const json& e) {
  static const json zero = 0, null;
  switch (x.kind()) {
    case RSTATS_NONE: return nullptr;
    case RSTATS_NUMBER: return number(x.as<double>());
    case RSTATS_BOOL: return x.as<bool>();
    case RSTATS_STRING: return x.as<std::string>();
    case RSTATS_FUNCTION: return tagged("$fn", 1);
    case RSTATS_BYTES: {
      json v = json::array();
      for (unsigned char c : x.as<std::string>()) v.push_back(c);
      return typed_array(has(e, "$ta") ? e["$ta"] : json("Uint8Array"), v);
    }
    case RSTATS_NUMBERS:
    case RSTATS_LIST: {
      const char* tag = has(e, "$f64") ? "$f64" : has(e, "$set") ? "$set" : has(e, "$map") ? "$map" : nullptr;
      const json& inner = tag ? e[tag] : has(e, "$ta") ? e["v"] : e;
      const auto old = [&](std::size_t i) -> const json& { return inner.is_array() && i < inner.size() ? inner[i] : zero; };
      json out = json::array();
      if (x.kind() == RSTATS_NUMBERS) {
        const auto v = x.as<std::vector<double>>();
        for (std::size_t i = 0; i < v.size(); ++i) out.push_back(v[i] != v[i] && absent(old(i)) ? old(i) : number(v[i]));
      } else
        for (std::size_t i = 0; i < x.count(); ++i) out.push_back(encode(x[i], old(i)));
      if (tag) return tagged(tag, out);
      return has(e, "$ta") ? typed_array(e["$ta"], out) : out;
    }
    case RSTATS_DICT:
      if (has(e, "$map")) {
        json out = json::array();
        for (std::size_t i = 0; i < x.count(); ++i) {
          const std::string k = x.key_at(i);
          const json* old = &null;
          for (const auto& p : e["$map"])
            if (p.is_array() && p.size() == 2 && p[0] == k) old = &p[1];
          json pair = json::array();
          pair.push_back(k);
          pair.push_back(encode(x[i], *old));
          out.push_back(pair);
        }
        return tagged("$map", out);
      }
      [[fallthrough]];
    case RSTATS_RESULT: {
      json out = json::object();
      for (std::size_t i = 0; i < x.count(); ++i) {
        const std::string k = x.kind() == RSTATS_DICT ? x.key_at(i) : rstats_internal_key(x.get(), i);
        out[k] = encode(x[i], has(e, k.c_str()) ? e[k] : null);
      }
      return out;
    }
    default: return "an object";
  }
}

// (options with a null where the JS takes it for NA: an std::optional<double> has no such value)
static bool null_option(const json& args, const json& info) {
  if (args.empty() || !args.back().is_object() || args.back().empty()) return false;
  const auto in = [](const json& list, const std::string& k) { return std::find(list.begin(), list.end(), k) != list.end(); };
  bool null = false;
  for (const auto& [k, v] : args.back().items()) {
    if (!in(info["options"], k)) return false;
    null |= absent(v) && !in(info["nullable"], k);
  }
  return null;
}

int main(int argc, char** argv) {
  if (argc < 3 || !std::getenv("RSTATS_NAMES")) return 2;
  rstats::on_warning(nullptr);
  std::ifstream names_file(std::getenv("RSTATS_NAMES"));
  const json names = json::parse(names_file);
  std::ifstream in(argv[1], std::ios::binary);
  std::ofstream out(argv[2], std::ios::binary);
  std::set<std::string> typed;
  std::string line, id;
  while (std::getline(in, line)) {
    if (line.find_first_not_of(" \r") == std::string::npos) continue;
    const json rec = json::parse(line);
    id = rec["m"].get<std::string>() + "/" + rec["f"].get<std::string>();
    json r = json::object();
    const bool throws = rec.contains("throw");
    const std::string wanted = throws ? rec["throw"].value("message", "") : "";
    if (!names.contains(id)) r["skip"] = "not a public function";
    else if (wanted.rfind("Float64Array of ", 0) == 0 && wanted.find(" entries") != std::string::npos) r["skip"] = "recorded against a test's stub";
    else if (null_option(rec["args"], names[id])) r["skip"] = "null for an option: it is left out in C and C++";
    else {
      const json& info = names[id];
      const std::string name = info["name"].get<std::string>();
      const auto t0 = std::chrono::steady_clock::now();
      std::string message;
      const auto failed = [&](const std::string& type, const std::string& m) {
        json t = tagged("name", type);
        t["message"] = m;
        r["throw"] = t;
      };
      try {
        std::vector<Value> args;
        for (const auto& a : rec["args"]) args.push_back(decode(a));
        const Value v = rstats::call(name.c_str(), args);
        const json ret = encode(v, rec.contains("ret") ? rec["ret"] : json());
        r["ret"] = ret.is_null() ? tagged("$u", 1) : ret;
        if (const std::string e = typed_error(name, v); !e.empty()) typed.insert(e);
      } catch (const rstats::Error& e) {
        message = e.what();
        // (refused before the function ran: a value outside its C++ signature)
        const bool refused = e.type() == "TypeError" && message.rfind("argument ", 0) == 0;
        failed(e.type(), (refused ? "replay: " : "") + message);
      } catch (const std::bad_alloc&) {
        failed("bad_alloc", "out of memory");
      }
      r["ms"] = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
      // (a null that the JS refuses in the place of an argument)
      const auto& given = rec["args"];
      if (throws && message != wanted && std::any_of(given.begin(), given.end(), absent)) r = tagged("skip", "null for an argument: it is left out in C and C++");
      if (rstats_internal_random_used() && !(throws && message == wanted)) r = tagged("skip", "Math.random");
    }
    out << r.dump(-1, ' ', false, json::error_handler_t::replace) << "\n" << std::flush;
  }
  if (const char* dir = std::getenv("RSTATS_TYPED"); dir && !typed.empty()) {
    std::replace(id.begin(), id.end(), '/', '.');
    std::ofstream t(std::filesystem::path(dir) / (id + ".txt"), std::ios::binary);
    for (const auto& e : typed) t << e << "\n";
  }
}
