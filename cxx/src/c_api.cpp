// The C interface (cxx/include/rstats/rstats.h) on the calls into the converted C++ (port/python/py_node.hpp, which is
// free of Python: port/python/py_bindings.cpp and the parts of tools/python/build.mjs implement it).
#define RSTATS_BUILD
#include "rstats/rstats.h"

#include <algorithm>
#include <mutex>
#include <new>
#include <random>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "py_node.hpp"

using rspy::Node;

struct rstats_value {
  Node n;
  bool failure = false;                       // (rstats_failure: only a callback returns it)
  mutable std::vector<std::string> keys;      // of a result: read once, the pointers given out stay
  mutable bool has_keys = false;
  mutable std::string type;
};
struct rstats_outcome {
  rspy::Outcome o;
};

namespace rstats_capi {
struct Name {
  const char* name;  // t_test
  const char* js;    // tTest
  const char* id;    // htest/tTest/tTest
};
extern const Name names[];
extern const std::size_t name_count;
extern const char* const version;
}  // namespace rstats_capi

namespace {

using namespace rstats_capi;

// The converted code counts references without atomics and collects its warnings in one place: one thread at a time.
// (recursive: a callback calls the library again)
std::recursive_mutex& lock() {
  static auto* m = new std::recursive_mutex;  // (never destroyed: values may be freed by the program's static objects)
  return *m;
}

template <class F>
auto guarded(F f) noexcept -> decltype(f()) {
  try {
    std::lock_guard g(lock());
    return f();
  } catch (...) {
    return decltype(f())();
  }
}

rstats_value* wrap(Node n) {
  auto* v = new rstats_value;
  v->n = std::move(n);
  return v;
}

const std::string& start() {
  static const std::string failed = [] {
    std::string s;
    for (const auto& e : rspy::init_errors()) s += (s.empty() ? "" : "; ") + e;
    rspy::setup();
    // (the generator behind functions that draw without set_seed)
    std::random_device rd;
    rspy::seed_math_random(static_cast<long long>((static_cast<unsigned long long>(rd()) << 32) | rd()));
    return s;
  }();
  return failed;
}

struct Callback final : rspy::CallableBase {
  rstats_callback f;
  void* user;
  void (*release)(void*);
  Callback(rstats_callback f_, void* u, void (*r)(void*)) : f(f_), user(u), release(r) {}
  Callback(const Callback&) = delete;
  ~Callback() override {
    if (release) release(user);
  }
  Node call(const std::vector<Node>& args) override {
    std::vector<rstats_value> v(args.size());
    std::vector<const rstats_value*> p(args.size());
    for (std::size_t i = 0; i < args.size(); ++i) {
      v[i].n = args[i];
      p[i] = &v[i];
    }
    rstats_value* r = f(user, p.data(), p.size());
    if (!r) rspy::throw_js("Error", "the function given as an argument failed");
    const Node n = std::move(r->n);
    const bool failure = r->failure;
    delete r;
    if (failure) rspy::throw_js("Error", *n.as<std::string>());
    return n;
  }
};

rstats_outcome* failed(const char* type, std::string message) {
  auto* o = new rstats_outcome;
  o->o.error = type;
  o->o.message = std::move(message);
  return o;
}

std::vector<Node> nodes(const rstats_value* const* args, std::size_t count) {
  std::vector<Node> v(count);
  for (std::size_t i = 0; i < count; ++i)
    if (args[i]) v[i] = args[i]->n;
  while (!v.empty() && v.back().as<rspy::Undef>()) v.pop_back();
  return v;
}

const std::vector<std::string>& fields(const rstats_value* x) {
  if (!x->has_keys) {
    const auto js = x->n.handle()->keys();
    // (two names that become one, autoArima's d and D: the other keeps its own)
    for (const auto& k : js) {
      const std::string s = rspy::snake(k);
      const bool clash = s != k && std::any_of(js.begin(), js.end(), [&](const auto& o) { return o != k && rspy::snake(o) == s; });
      x->keys.push_back(clash ? k : s);
    }
    x->has_keys = true;
  }
  return x->keys;
}

// The field of a held object by its JS name or by the name p_value
bool field(const rspy::HandleBase& h, const std::string& name, Node& out) {
  if (h.get(name, out)) return true;
  for (const auto& k : h.keys())
    if (rspy::snake(k) == name) return h.get(k, out);
  return false;
}

// What format is given for a grid of emmeans: its summary, which R prints (means with their intervals, contrasts with
// their tests). The format of a grid itself has the estimates and standard errors alone. (as python's _display.py)
Node with_tests(const Node& x) {
  static const int summary = rspy::find_function("models/emmeans/emmSummary");
  const auto* h = x.handle();
  if (!h || summary < 0) return x;
  const auto of_grid = [](const Node& g) {
    auto o = rspy::call_function(summary, {g});
    return o.error.empty() ? o.ret : g;
  };
  const std::string type = h->type_name();
  if (type == "EmmGrid") return of_grid(x);
  if (type != "EmmList" && type != "EmtrendsList") return x;
  auto d = std::make_shared<rspy::Dict>();
  for (const auto& k : h->keys()) {
    Node v;
    if (!h->get(k, v)) continue;
    const bool grid = v.handle() && v.handle()->type_name() == "EmmGrid";
    d->emplace_back(k, grid ? of_grid(v) : v);
  }
  return Node(d);
}

}  // namespace

extern "C" {

int32_t rstats_abi_version(void) { return RSTATS_ABI_VERSION; }
const char* rstats_version(void) { return version; }

rstats_value* rstats_none(void) { return guarded([] { return wrap(Node()); }); }
rstats_value* rstats_null(void) { return guarded([] { return wrap(Node(rspy::Null{})); }); }
rstats_value* rstats_number(double x) { return guarded([&] { return wrap(Node(x)); }); }
rstats_value* rstats_bool(int32_t x) { return guarded([&] { return wrap(Node(x != 0)); }); }
rstats_value* rstats_string(const char* s, size_t n) {
  return guarded([&] { return wrap(Node(n ? std::string(s, n) : std::string())); });
}
rstats_value* rstats_bytes(const void* data, size_t n) {
  return guarded([&] {
    auto b = std::make_shared<rspy::Bytes>();
    if (n) b->v.assign(static_cast<const char*>(data), n);
    return wrap(Node(b));
  });
}
rstats_value* rstats_numbers(const double* x, size_t n) {
  return guarded([&] {
    auto p = std::make_shared<rspy::Nums>();
    if (n) p->v.assign(x, x + n);
    p->typed = true;
    return wrap(Node(p));
  });
}
rstats_value* rstats_list(void) { return guarded([] { return wrap(Node(std::make_shared<rspy::Arr>())); }); }
rstats_value* rstats_dict(void) { return guarded([] { return wrap(Node(std::make_shared<rspy::Dict>())); }); }
int32_t rstats_list_add(rstats_value* l, const rstats_value* x) {
  return guarded([&]() -> int32_t {
    auto p = l ? l->n.as<std::shared_ptr<rspy::Arr>>() : nullptr;
    if (!p) return 0;
    (*p)->push_back(x ? x->n : Node());
    return 1;
  });
}
int32_t rstats_dict_set(rstats_value* d, const char* key, size_t n, const rstats_value* x) {
  return guarded([&]() -> int32_t {
    auto p = d ? d->n.as<std::shared_ptr<rspy::Dict>>() : nullptr;
    if (!p) return 0;
    const std::string k(key, n);
    Node v = x ? x->n : Node();
    for (auto& [name, old] : **p)
      if (name == k) {
        old = std::move(v);
        return 1;
      }
    (*p)->emplace_back(k, std::move(v));
    return 1;
  });
}
rstats_value* rstats_function(rstats_callback f, void* user, void (*release)(void*)) {
  return guarded([&] { return wrap(Node(std::shared_ptr<rspy::CallableBase>(std::make_shared<Callback>(f, user, release)))); });
}
rstats_value* rstats_failure(const char* message) {
  return guarded([&] {
    auto* v = wrap(Node(std::string(message ? message : "")));
    v->failure = true;
    return v;
  });
}
rstats_value* rstats_value_copy(const rstats_value* x) {
  return guarded([&] { return x ? wrap(x->n) : nullptr; });
}
void rstats_value_free(rstats_value* x) {
  if (x) guarded([&] { delete x; });
}

int32_t rstats_kind(const rstats_value* x) {
  if (!x) return RSTATS_NONE;
  struct V {
    int32_t operator()(const rspy::Undef&) const { return RSTATS_NONE; }
    int32_t operator()(const rspy::Null&) const { return RSTATS_NONE; }
    int32_t operator()(double) const { return RSTATS_NUMBER; }
    int32_t operator()(bool) const { return RSTATS_BOOL; }
    int32_t operator()(const std::string&) const { return RSTATS_STRING; }
    int32_t operator()(const std::shared_ptr<rspy::Nums>&) const { return RSTATS_NUMBERS; }
    int32_t operator()(const std::shared_ptr<rspy::Arr>&) const { return RSTATS_LIST; }
    int32_t operator()(const std::shared_ptr<rspy::Dict>&) const { return RSTATS_DICT; }
    int32_t operator()(const std::shared_ptr<rspy::HandleBase>&) const { return RSTATS_RESULT; }
    int32_t operator()(const std::shared_ptr<rspy::Bytes>&) const { return RSTATS_BYTES; }
    int32_t operator()(const std::shared_ptr<rspy::CallableBase>&) const { return RSTATS_FUNCTION; }
    int32_t operator()(const rspy::Opaque&) const { return RSTATS_OTHER; }
  };
  return std::visit(V{}, x->n.v);
}
int32_t rstats_get_number(const rstats_value* x, double* out) {
  auto p = x ? x->n.as<double>() : nullptr;
  if (p) *out = *p;
  return p != nullptr;
}
int32_t rstats_get_bool(const rstats_value* x, int32_t* out) {
  auto p = x ? x->n.as<bool>() : nullptr;
  if (p) *out = *p;
  return p != nullptr;
}
const char* rstats_get_string(const rstats_value* x, size_t* n) {
  if (!x) return nullptr;
  const std::string* s = x->n.as<std::string>();
  if (const auto* b = x->n.bytes()) s = &b->v;
  if (!s) return nullptr;
  if (n) *n = s->size();
  return s->c_str();
}
const double* rstats_get_numbers(const rstats_value* x, size_t* n) {
  const auto* a = x ? x->n.nums() : nullptr;
  if (!a) return nullptr;
  if (n) *n = a->v.size();
  static const double none = 0;
  return a->v.empty() ? &none : a->v.data();  // (NULL is for another kind)
}
size_t rstats_size(const rstats_value* x) {
  return guarded([&]() -> size_t {
    if (!x) return 0;
    if (const auto* a = x->n.nums()) return a->v.size();
    if (const auto* a = x->n.arr()) return a->size();
    if (const auto* d = x->n.dict()) return d->size();
    if (x->n.handle()) return fields(x).size();
    return 0;
  });
}
rstats_value* rstats_at(const rstats_value* x, size_t i) {
  return guarded([&]() -> rstats_value* {
    if (!x) return nullptr;
    if (const auto* a = x->n.nums()) return i < a->v.size() ? wrap(Node(a->v[i])) : nullptr;
    if (const auto* a = x->n.arr()) return i < a->size() ? wrap((*a)[i]) : nullptr;
    if (const auto* d = x->n.dict()) return i < d->size() ? wrap((*d)[i].second) : nullptr;
    if (const auto* h = x->n.handle()) {
      const auto keys = h->keys();
      Node out;
      if (i < keys.size() && h->get(keys[i], out)) return wrap(std::move(out));
    }
    return nullptr;
  });
}
const char* rstats_key(const rstats_value* x, size_t i, size_t* n) {
  return guarded([&]() -> const char* {
    const std::string* s = nullptr;
    if (x && x->n.dict() && i < x->n.dict()->size()) s = &(*x->n.dict())[i].first;
    else if (x && x->n.handle() && i < fields(x).size()) s = &fields(x)[i];
    if (!s) return nullptr;
    if (n) *n = s->size();
    return s->c_str();
  });
}
rstats_value* rstats_field(const rstats_value* x, const char* name) {
  return guarded([&]() -> rstats_value* {
    if (!x) return nullptr;
    if (const auto* d = x->n.dict()) {
      for (const auto& [k, v] : *d)
        if (k == name) return wrap(v);
    } else if (const auto* h = x->n.handle()) {
      Node out;
      if (field(*h, name, out)) return wrap(std::move(out));
    }
    return nullptr;
  });
}
const char* rstats_type_name(const rstats_value* x) {
  return guarded([&]() -> const char* {
    if (!x || !x->n.handle()) return nullptr;
    if (x->type.empty()) x->type = x->n.handle()->type_name();
    return x->type.c_str();
  });
}

rstats_outcome* rstats_call(const char* name, const rstats_value* const* args, size_t count) {
  return guarded([&]() -> rstats_outcome* {
    if (const auto& e = start(); !e.empty()) return failed("internal", "the library did not start: " + e);
    static const auto index = [] {
      std::unordered_map<std::string_view, int> m;
      for (std::size_t i = 0; i < name_count; ++i) {
        const int f = rspy::find_function(names[i].id);
        m.emplace(names[i].name, f);
        m.emplace(names[i].js, f);
      }
      return m;
    }();
    const auto it = index.find(name);
    if (it == index.end() || it->second < 0) return failed("TypeError", "there is no function '" + std::string(name) + "'");
    auto given = nodes(args, count);
    static const int format = rspy::find_function("format/index/format");
    if (it->second == format && !given.empty()) given[0] = with_tests(given[0]);
    auto* o = new rstats_outcome;
    o->o = rspy::call_function(it->second, given);
    return o;
  });
}
rstats_outcome* rstats_call_value(const rstats_value* f, const rstats_value* const* args, size_t count) {
  return guarded([&]() -> rstats_outcome* {
    start();
    const auto c = f ? f->n.callable() : nullptr;
    if (!c) return failed("TypeError", "the value is not a function");
    auto* o = new rstats_outcome;
    o->o = rspy::call_callable(*c, nodes(args, count));
    return o;
  });
}
const char* rstats_error(const rstats_outcome* o) {
  return !o ? "out of memory" : o->o.error.empty() ? nullptr : o->o.message.c_str();
}
const char* rstats_error_type(const rstats_outcome* o) {
  return !o ? "bad_alloc" : o->o.error.empty() ? nullptr : o->o.error.c_str();
}
rstats_value* rstats_result(const rstats_outcome* o) {
  return guarded([&] { return o && o->o.error.empty() ? wrap(o->o.ret) : nullptr; });
}
size_t rstats_warning_count(const rstats_outcome* o) { return o ? o->o.warnings.size() : 0; }
const char* rstats_warning(const rstats_outcome* o, size_t i) {
  return i < rstats_warning_count(o) ? o->o.warnings[i].second.c_str() : nullptr;
}
const char* rstats_warning_source(const rstats_outcome* o, size_t i) {
  return i < rstats_warning_count(o) ? o->o.warnings[i].first.c_str() : nullptr;
}
void rstats_outcome_free(rstats_outcome* o) {
  if (o) guarded([&] { delete o; });
}

// (for cxx/tests/replay.cpp: not in the header)
RSTATS_API int32_t rstats_internal_random_used(void) { return rspy::math_random_used(); }
RSTATS_API const char* rstats_internal_key(const rstats_value* x, size_t i) {
  thread_local std::string k;
  k = x->n.handle()->keys().at(i);
  return k.c_str();
}

size_t rstats_function_count(void) { return name_count; }
const char* rstats_function_name(size_t i) { return i < name_count ? names[i].name : nullptr; }

}  // extern "C"
