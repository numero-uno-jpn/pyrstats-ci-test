// rstats: what the typed functions (rstats/rstats.hpp) are built on. PROTOTYPE.
// Header only, on the C interface (rstats.h): it may be compiled by another compiler, or with other settings, than the
// library. C++17; with C++20 the options can be written in place: t_test(x, y, {.var_equal = true}).
#pragma once

#include <array>
#include <cmath>
#include <cstdio>
#include <exception>
#include <fstream>
#include <functional>
#include <initializer_list>
#include <iterator>
#include <limits>
#include <map>
#include <memory>
#include <new>
#include <optional>
#include <ostream>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "rstats.h"

namespace rstats {

// An error that the library reports: the message is the one R or rStats.js gives
class Error : public std::runtime_error {
 public:
  Error(std::string type, const std::string& message) : std::runtime_error(message), type_(std::move(type)) {}
  // "TypeError", "RangeError", "Error"
  const std::string& type() const noexcept { return type_; }

 private:
  std::string type_;
};

struct Warning {
  std::string source;  // the function that gave it
  std::string message;
};
namespace detail {
inline std::function<void(const Warning&)>& warning_handler() {
  static std::function<void(const Warning&)> f = [](const Warning& w) {
    std::fprintf(stderr, "rstats warning: %s: %s\n", w.source.c_str(), w.message.c_str());
  };
  return f;
}
}  // namespace detail
// What happens with a warning (R's warning()): by default it is written to stderr. An empty function ignores them.
// (the results also hold their warnings: the field `warnings`). Set it before other threads call the library.
inline void on_warning(std::function<void(const Warning&)> f) { detail::warning_handler() = std::move(f); }

class Value;
class DataFrame;
using Function = std::function<Value(const std::vector<Value>&)>;

namespace detail {
template <class T, class = void>
struct Get;  // Value -> T
template <class T>
struct is_optional : std::false_type {};
template <class T>
struct is_optional<std::optional<T>> : std::true_type {};

// A container of numbers, contiguous (std::vector, std::array, std::span, Eigen::VectorXd ...)
template <class C, class = void>
struct is_numeric_range : std::false_type {};
template <class C>
struct is_numeric_range<C, std::void_t<decltype(*std::declval<const C&>().data()), decltype(std::declval<const C&>().size())>>
    : std::bool_constant<std::is_arithmetic_v<std::decay_t<decltype(*std::declval<const C&>().data())>> &&
                         !std::is_same_v<std::decay_t<decltype(*std::declval<const C&>().data())>, char> &&
                         !std::is_same_v<std::decay_t<decltype(*std::declval<const C&>().data())>, bool>> {};
}  // namespace detail

// An argument that is an array of numbers: made from a std::vector, a std::array, an array or a list {1, 2, 3}. It
// refers to doubles without copying them, so it is for passing on, not for keeping.
class Numbers {
 public:
  Numbers() = default;  // left out: not an empty array
  Numbers(const double* x, std::size_t n) : p_(x), n_(n), given_(true) {}
  Numbers(std::initializer_list<double> x) : own_(x), p_(own_.data()), n_(own_.size()), given_(true) {}
  template <std::size_t N>
  Numbers(const double (&x)[N]) : p_(x), n_(N), given_(true) {}
  template <class C, std::enable_if_t<detail::is_numeric_range<C>::value, int> = 0>
  Numbers(const C& x) : n_(static_cast<std::size_t>(x.size())), given_(true) {
    if constexpr (std::is_same_v<std::decay_t<decltype(*x.data())>, double>) p_ = x.data();
    else {
      own_.assign(x.data(), x.data() + n_);
      p_ = own_.data();
    }
  }
  Numbers(const Numbers& o) : own_(o.own_), p_(own_.empty() ? o.p_ : own_.data()), n_(o.n_), given_(o.given_) {}
  Numbers(Numbers&& o) noexcept : own_(std::move(o.own_)), p_(own_.empty() ? o.p_ : own_.data()), n_(o.n_), given_(o.given_) {}
  Numbers& operator=(const Numbers&) = delete;
  const double* data() const { return p_; }
  std::size_t size() const { return n_; }
  bool given() const { return given_; }

 private:
  std::vector<double> own_;
  const double* p_ = nullptr;
  std::size_t n_ = 0;
  bool given_ = false;
};

// Any value of the library. The results of the typed functions are Values with named fields.
class Value {
 public:
  Value() = default;  // none: an argument left out
  Value(double x) : Value(own(rstats_number(x))) {}
  Value(int x) : Value(static_cast<double>(x)) {}
  Value(bool x) : Value(own(rstats_bool(x))) {}
  Value(const char* s) : Value(std::string(s)) {}
  Value(const std::string& s) : Value(own(rstats_string(s.data(), s.size()))) {}
  Value(const Numbers& x) {
    if (x.given()) p_ = own(rstats_numbers(x.data(), x.size()));
  }
  template <class C, std::enable_if_t<detail::is_numeric_range<C>::value, int> = 0>
  Value(const C& x) : Value(Numbers(x)) {}
  Value(std::initializer_list<double> x) : Value(Numbers(x)) {}
  Value(std::initializer_list<const char*> x) : Value(list()) {
    for (const char* s : x) add(s);
  }
  // (of strings, of bools, of vectors, of optionals: a missing value is an empty optional)
  template <class T, std::enable_if_t<!std::is_arithmetic_v<T> || std::is_same_v<T, bool>, int> = 0>
  Value(const std::vector<T>& x) : Value(list()) {
    for (const auto& e : x) add(static_cast<const T&>(e));
  }
  template <class T>
  Value(const std::optional<T>& x) {
    if (x) *this = Value(*x);
  }
  template <class T>
  Value(const std::map<std::string, T>& x) : Value(dict()) {
    for (const auto& [k, v] : x) set(k, v);
  }
  Value(Function f);
  // (a function of numbers: optimize, integrate)
  Value(std::function<double(double)> f);
  Value(std::function<double(const std::vector<double>&)> f);

  static Value null() { return Value(own(rstats_null())); }
  static Value list() { return Value(own(rstats_list())); }
  static Value dict() { return Value(own(rstats_dict())); }
  // Of any contents: Value::dict({{"g", {"a", "b"}}, {"n", 3}})
  static Value list(std::initializer_list<Value> x) {
    Value v = list();
    for (const auto& e : x) v.add(e);
    return v;
  }
  static Value dict(std::initializer_list<std::pair<std::string, Value>> x);
  static Value bytes(const std::string& x) { return Value(own(rstats_bytes(x.data(), x.size()))); }

  // (for making a list or a dict; they change the contents that all copies of it share)
  Value& add(const Value& x) {
    if (!rstats_list_add(p_.get(), x.get())) throw Error("TypeError", "the value is not a list");
    return *this;
  }
  Value& set(const std::string& key, const Value& x) {
    if (!rstats_dict_set(p_.get(), key.data(), key.size(), x.get())) throw Error("TypeError", "the value is not a dict");
    return *this;
  }

  int kind() const { return rstats_kind(p_.get()); }
  bool is_none() const { return kind() == RSTATS_NONE; }
  // As a double, a std::string, a std::vector<double>, a std::optional<...>, TTestResult ...
  template <class T>
  T as() const {
    return detail::Get<T>::get(*this);
  }
  std::size_t count() const { return rstats_size(p_.get()); }
  Value operator[](std::size_t i) const {
    rstats_value* v = rstats_at(p_.get(), i);
    if (!v) throw Error("RangeError", "there is no element " + std::to_string(i));
    return Value(own(v));
  }
  std::string key_at(std::size_t i) const {
    std::size_t n = 0;
    const char* s = rstats_key(p_.get(), i, &n);
    if (!s) throw Error("RangeError", "there is no field " + std::to_string(i));
    return std::string(s, n);
  }
  bool has_field(const std::string& name) const { return own(rstats_field(p_.get(), name.c_str())) != nullptr; }
  template <class T = Value>
  T field(const std::string& name) const {
    auto v = own(rstats_field(p_.get(), name.c_str()));
    if constexpr (detail::is_optional<T>::value) {
      if (!v) return std::nullopt;
    }
    if (!v) throw Error("RangeError", "there is no field '" + name + "'");
    try {
      return Value(std::move(v)).template as<T>();
    } catch (const Error& e) {
      throw Error(e.type(), "'" + name + "': " + e.what());
    }
  }
  std::string type_name() const {
    const char* s = rstats_type_name(p_.get());
    return s ? s : "";
  }
  // Calls a function that the library returned, ecdf(x)(1.5)
  template <class... A>
  Value operator()(const A&... a) const;

  const rstats_value* get() const { return p_.get(); }

  // (the C interface)
  using Handle = std::shared_ptr<rstats_value>;
  static Handle own(rstats_value* v) { return v ? Handle(v, rstats_value_free) : Handle(); }
  explicit Value(Handle p) : p_(std::move(p)) {}

 private:
  Handle p_;
};

inline Value Value::dict(std::initializer_list<std::pair<std::string, Value>> x) {
  Value v = dict();
  for (const auto& [k, e] : x) v.set(k, e);
  return v;
}

namespace detail {

[[noreturn]] inline void wrong_kind(const Value& v, const char* wanted) {
  static const char* const names[] = {"nothing", "a number", "a bool", "a string", "an array of numbers", "a list", "a dict", "a result", "bytes", "a function", "an object"};
  const int k = v.kind();
  throw Error("TypeError", std::string("the value is ") + (k >= 0 && k <= 10 ? names[k] : "of an unknown kind") + ", not " + wanted);
}

template <class T>
struct Get<T, std::enable_if_t<std::is_base_of_v<Value, T>>> {
  static T get(const Value& v) {
    if constexpr (std::is_same_v<T, Value>) return v;
    else return T(v);
  }
};
template <>
struct Get<double> {
  static double get(const Value& v) {
    double x = 0;
    if (rstats_get_number(v.get(), &x)) return x;
    if (v.is_none()) return std::numeric_limits<double>::quiet_NaN();  // (a missing number)
    wrong_kind(v, "a number");
  }
};
template <>
struct Get<bool> {
  static bool get(const Value& v) {
    std::int32_t x = 0;
    if (rstats_get_bool(v.get(), &x)) return x != 0;
    wrong_kind(v, "a bool");
  }
};
template <>
struct Get<std::string> {
  static std::string get(const Value& v) {
    std::size_t n = 0;
    if (const char* s = rstats_get_string(v.get(), &n)) return std::string(s, n);
    wrong_kind(v, "a string");
  }
};
template <class T>
struct Get<std::optional<T>> {
  static std::optional<T> get(const Value& v) {
    if (v.is_none()) return std::nullopt;
    return v.as<T>();
  }
};
// (one value where the library gives one or several: a vector of one)
template <class T>
struct Get<std::vector<T>> {
  static std::vector<T> get(const Value& v) {
    if constexpr (std::is_same_v<T, double>) {
      std::size_t n = 0;
      if (const double* p = rstats_get_numbers(v.get(), &n)) return std::vector<double>(p, p + n);
    }
    std::vector<T> out;
    if (v.kind() != RSTATS_LIST && v.kind() != RSTATS_NUMBERS) {
      if (v.is_none() || v.kind() == RSTATS_DICT) wrong_kind(v, "a list");
      out.push_back(v.as<T>());
      return out;
    }
    const std::size_t n = v.count();
    out.reserve(n);
    for (std::size_t i = 0; i < n; ++i) out.push_back(v[i].as<T>());
    return out;
  }
};
template <class T, std::size_t N>
struct Get<std::array<T, N>> {
  static std::array<T, N> get(const Value& v) {
    const auto a = v.as<std::vector<T>>();
    if (a.size() != N) throw Error("TypeError", "the value has " + std::to_string(a.size()) + " elements, not " + std::to_string(N));
    std::array<T, N> out{};
    for (std::size_t i = 0; i < N; ++i) out[i] = a[i];
    return out;
  }
};

}  // namespace detail

// A Value that is not an array of numbers, a number or a list {1, 2}: where another overload takes those as Numbers, so
// that cov(x, y) and solve(a, b) are not ambiguous. (an array where only this one fits: Value(x))
class OtherValue : public Value {
 public:
  OtherValue() = default;
  template <class T, std::enable_if_t<std::is_constructible_v<Value, const T&> && !std::is_constructible_v<Numbers, const T&> && !std::is_arithmetic_v<T>, int> = 0>
  OtherValue(const T& x) : Value(x) {}
};
// A string where another overload takes Numbers: {0.5, 0.25} is also a list of characters for a std::string
class Text : public std::string {
 public:
  Text(const char* s) : std::string(s) {}
  Text(const std::string& s) : std::string(s) {}
};

// An option that takes several numbers, or strings: .xout = {1.5, 2.5}, .xout = x, .xout = 2.5
class NumberList : public std::optional<std::vector<double>> {
 public:
  NumberList() = default;
  NumberList(std::initializer_list<double> x) : optional(std::in_place, x) {}
  NumberList(double x) : optional(std::in_place, 1, x) {}
  template <class C, std::enable_if_t<detail::is_numeric_range<C>::value, int> = 0>
  NumberList(const C& x) : optional(std::in_place, x.data(), x.data() + x.size()) {}
};
class StringList : public std::optional<std::vector<std::string>> {
 public:
  StringList() = default;
  StringList(std::initializer_list<const char*> x) : optional(std::in_place, x.begin(), x.end()) {}
  StringList(const char* x) : optional(std::in_place, 1, x) {}
  StringList(const std::string& x) : optional(std::in_place, 1, x) {}
  StringList(const std::vector<std::string>& x) : optional(std::in_place, x) {}
};

// A result whose type depends on the arguments: EmmGrid g = emmeans(fit, "dose"). Another type than the one it has is an
// Error, at the latest when a field is read.
template <class... T>
class OneOf : public Value {
 public:
  explicit OneOf(const Value& v) : Value(v) {}
  template <class U, std::enable_if_t<(std::is_same_v<U, T> || ...), int> = 0>
  operator U() const {
    return as<U>();
  }
};

// Names with values of one type, in the order of the library
template <class T>
class Dict : public Value {
 public:
  explicit Dict(const Value& v) : Value(v) {}
  std::vector<std::string> names() const {
    std::vector<std::string> v;
    for (std::size_t i = 0; i < count(); ++i) v.push_back(key_at(i));
    return v;
  }
  T at(const std::string& name) const { return field<T>(name); }
};

// Columns of numbers, strings or bools: DataFrame{{"y", y}, {"g", g}}. A missing value is NaN in a column of numbers,
// an empty std::optional in another.
class DataFrame : public Value {
 public:
  DataFrame() : Value(dict()) {}
  DataFrame(std::initializer_list<std::pair<std::string, Value>> columns) : DataFrame() {
    for (const auto& [k, v] : columns) set(k, v);
  }
  explicit DataFrame(const Value& v) : Value(v) {}
  std::vector<std::string> names() const {
    std::vector<std::string> v;
    for (std::size_t i = 0; i < count(); ++i) v.push_back(key_at(i));
    return v;
  }
  template <class T>
  std::vector<T> column(const std::string& name) const {
    return field<std::vector<T>>(name);
  }
};

namespace detail {

// An exception of a function given to the library ends the call and is thrown again on the other side of it
inline std::exception_ptr& pending_exception() {
  thread_local std::exception_ptr p;
  return p;
}
inline rstats_value* callback(void* user, const rstats_value* const* args, std::size_t n) {
  try {
    std::vector<Value> a;
    a.reserve(n);
    for (std::size_t i = 0; i < n; ++i) a.emplace_back(Value::own(rstats_value_copy(args[i])));
    const Value r = (*static_cast<Function*>(user))(a);
    return r.get() ? rstats_value_copy(r.get()) : rstats_none();
  } catch (const std::exception& e) {
    pending_exception() = std::current_exception();
    return rstats_failure(e.what());
  } catch (...) {
    pending_exception() = std::current_exception();
    return nullptr;
  }
}

inline Value finish(rstats_outcome* raw) {
  const std::unique_ptr<rstats_outcome, void (*)(rstats_outcome*)> o(raw, rstats_outcome_free);
  const auto thrown = std::exchange(pending_exception(), nullptr);
  if (!raw) throw std::bad_alloc();
  if (const auto& f = warning_handler())
    for (std::size_t i = 0; i < rstats_warning_count(raw); ++i) f(Warning{rstats_warning_source(raw, i), rstats_warning(raw, i)});
  if (const char* message = rstats_error(raw)) {
    if (thrown) std::rethrow_exception(thrown);
    const std::string type = rstats_error_type(raw);
    if (type == "bad_alloc") throw std::bad_alloc();
    throw Error(type, message);
  }
  return Value(Value::own(rstats_result(raw)));
}
// (an argument that must be given: {} is an empty array, not one left out)
inline Value required(const Numbers& x) { return x.given() ? Value(x) : Value(Numbers(nullptr, 0)); }
inline std::vector<const rstats_value*> pointers(const std::vector<Value>& a) {
  std::vector<const rstats_value*> p;
  p.reserve(a.size());
  for (const auto& v : a) p.push_back(v.get());
  return p;
}

// The options that were given, by their names in the library
class Options {
 public:
  template <class T>
  Options& put(const char* name, const std::optional<T>& x) {
    if (x) set(name, Value(*x));
    return *this;
  }
  Options& put(const char* name, const Value& x) {
    if (x.get()) set(name, x);
    return *this;
  }
  // (auto_arima's d and D: the library also takes the name in lower case, and would read a d alone as D too)
  template <class T>
  Options& put_apart(const char* name, const std::optional<T>& x) {
    if (x || !v_.get()) return put(name, x);
    v_.set(name, Value());
    return *this;
  }
  const Value& value() const { return v_; }

 private:
  void set(const char* name, const Value& x) {
    if (!v_.get()) v_ = Value::dict();
    v_.set(name, x);
  }
  Value v_;
};

}  // namespace detail

inline Value::Value(Function f)
    : Value(own(rstats_function(detail::callback, new Function(std::move(f)), [](void* p) { delete static_cast<Function*>(p); }))) {}
inline Value::Value(std::function<double(double)> f)
    : Value(Function([f = std::move(f)](const std::vector<Value>& a) { return Value(f(a.at(0).as<double>())); })) {}
inline Value::Value(std::function<double(const std::vector<double>&)> f)
    : Value(Function([f = std::move(f)](const std::vector<Value>& a) { return Value(f(a.at(0).as<std::vector<double>>())); })) {}

// Calls any function of the library by its name, with arguments and a result without fixed types
inline Value call(const char* name, const std::vector<Value>& args) {
  const auto p = detail::pointers(args);
  return detail::finish(rstats_call(name, p.data(), p.size()));
}
template <class... A>
Value Value::operator()(const A&... a) const {
  const std::vector<Value> args{Value(a)...};
  const auto p = detail::pointers(args);
  return detail::finish(rstats_call_value(get(), p.data(), p.size()));
}

// The contents of a file, for the functions that read one (read_csv, read_sav, read_xlsx)
inline Value file(const std::string& path) {
  std::ifstream f(path, std::ios::binary);
  if (!f) throw Error("Error", "cannot open the file " + path);
  return Value::bytes(std::string(std::istreambuf_iterator<char>(f), {}));
}

}  // namespace rstats
