// Conversion between the tagged JSON of the traces (tools/trace/recorder.mjs) and the C++ types of the port, for the
// replay harness. Structs are converted through their js_fields reflection.
#pragma once
#include <chrono>

#include "js.hpp"
#include "nlohmann/json.hpp"

namespace js::replay {

// The time of the function call alone, in ms (-1 until a binding timed it): the bindings call call_start after the
// arguments are decoded and call_end before the result is encoded
inline std::chrono::steady_clock::time_point& call_t0() {
  static std::chrono::steady_clock::time_point t;
  return t;
}
inline double& call_ms() {
  static double ms = -1;
  return ms;
}
inline void call_start() { call_t0() = std::chrono::steady_clock::now(); }
inline void call_end() { call_ms() = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - call_t0()).count(); }

// Whether an argument of the current call had a null where its C++ type has none (an optional without js::Null),
// restored as left out: R's NA passed against the type, which the C++ takes for left out (from_json; replay_main.cpp
// reports it, run.mjs skips such a call when it differs)
inline bool& null_lost() {
  static bool v = false;
  return v;
}

// The required fields the arguments of the current call left out (from_json; replay_main.cpp reports them)
inline std::vector<std::string>& missing_fields() {
  static std::vector<std::string> v;
  return v;
}

using json = nlohmann::ordered_json;  // (a data frame's columns keep their order)

struct Binding {
  const char* mod;
  const char* fn;
  std::function<json(const json&)> call;
};

inline bool tagged(const json& j, const char* tag) { return j.is_object() && j.contains(tag); }
inline bool is_undef(const json& j) { return tagged(j, "$u"); }
inline bool plain_object(const json& j) {
  if (!j.is_object()) return false;
  for (auto it = j.begin(); it != j.end(); ++it)
    if (!it.key().empty() && it.key()[0] == '$' && it.key() != "$class") return false;
  return true;
}
inline json undefined_json() { return json{{"$u", 1}}; }

inline double num(const json& j) {
  if (j.is_number()) return j.get<double>();
  if (tagged(j, "$n")) {
    auto s = j["$n"].get<std::string>();
    if (s == "NaN") return NaN;
    if (s == "Infinity") return Infinity;
    if (s == "-Infinity") return -Infinity;
    if (s == "-0") return -0.0;
  }
  if (is_undef(j)) return NaN;
  if (j.is_boolean()) return j.get<bool>() ? 1 : 0;
  if (j.is_null()) {
    null_lost() = true;  // (R's NA in a place of a number: 0 as ToNumber(null), not the JS's missing value)
    return 0;
  }
  throw TypeError("replay: not a number: " + j.dump().substr(0, 80));
}
inline json num_json(double v) {
  if (js::is_null_nan(v)) return json(nullptr);  // (a null carried through a number place, js_core.hpp null_nan)
  if (js::fp::isnan(v)) return json{{"$n", "NaN"}};
  if (js::fp::isinf(v)) return json{{"$n", v > 0 ? "Infinity" : "-Infinity"}};
  if (v == 0 && js::fp::signbit(v)) return json{{"$n", "-0"}};
  return json(v);
}

template <class T>
T from_json(const json& j);
template <class T>
bool matches(const json& j);
template <class T>
json to_json(const T& v);
template <class V>
bool variant_matches(const json& j);

// (the value type of an optional, T itself otherwise: matches' scalar fields)
template <class T>
struct opt_value_ {
  using type = T;
};
template <class T>
struct opt_value_<std::optional<T>> {
  using type = T;
};
template <class T>
using opt_value_t = typename opt_value_<T>::type;

template <class T>
int match_score(const json& j);
template <class V, std::size_t I = 0>
V variant_from_json(const json& j) {
  int best = -1, bestScore = -1;
  [&]<std::size_t... K>(std::index_sequence<K...>) {
    ((matches<std::variant_alternative_t<K, V>>(j) && match_score<std::variant_alternative_t<K, V>>(j) > bestScore
          ? (best = static_cast<int>(K), bestScore = match_score<std::variant_alternative_t<K, V>>(j), 0)
          : 0),
     ...);
  }(std::make_index_sequence<std::variant_size_v<V>>{});
  if (best < 0 && plain_object(j)) {
    // an object that fits no alternative (`vcovHC({})`: the function's own check must throw; a test's partial dist
    // { values, size, labels }, cmdscale): the struct alternative with the most of its keys, the first of equals; its
    // unknown keys are kept in js_extra_keys
    [&]<std::size_t... K>(std::index_sequence<K...>) {
      ((is_obj_v<std::variant_alternative_t<K, V>> && match_score<std::variant_alternative_t<K, V>>(j) > bestScore
            ? (best = static_cast<int>(K), bestScore = match_score<std::variant_alternative_t<K, V>>(j), 0)
            : 0),
       ...);
    }(std::make_index_sequence<std::variant_size_v<V>>{});
  }
  // (a typed array where the union has plain arrays only, Int32Array labels: the JS reads its numbers the same way)
  if (best < 0 && (tagged(j, "$f64") || (tagged(j, "$ta") && j["$ta"] != "BigInt64Array" && j["$ta"] != "BigUint64Array"))) {
    const json plain = j[tagged(j, "$f64") ? "$f64" : "v"];
    if (variant_matches<V>(plain)) return variant_from_json<V>(plain);
  }
  if (best < 0) throw TypeError("replay: no union alternative matches " + j.dump().substr(0, 80));
  return [&]<std::size_t... K>(std::index_sequence<K...>) {
    V out;
    ((static_cast<int>(K) == best ? (out = V(std::in_place_index<K>, from_json<std::variant_alternative_t<K, V>>(j)), 0) : 0), ...);
    return out;
  }(std::make_index_sequence<std::variant_size_v<V>>{});
}
template <class T>
bool matches(const json& j);
// How well a JSON value fits T beyond matching: for a struct the number of the object's keys that are its fields
template <class T>
int match_score(const json& j) {
  if constexpr (is_obj_v<T>) {
    if (!j.is_object()) return 0;
    using S = typename T::element_type;
    if constexpr (is_struct_v<S>) {
      S probe;
      int n = 0;
      for (auto it = j.begin(); it != j.end(); ++it) {
        bool found = false;
        probe.js_fields([&](const char* k, const auto&) { found |= it.key() == k; });
        if (found) n++;
      }
      return n;
    }
    return 0;
  } else if constexpr (is_optional_v<T>) {
    return is_undef(j) || j.is_null() ? 0 : match_score<typename T::value_type>(j);
  } else return 0;
}

template <class T>
bool matches(const json& j) {
  if constexpr (std::is_same_v<T, double>) return j.is_number() || tagged(j, "$n");
  else if constexpr (std::is_same_v<T, bool>) return j.is_boolean();
  else if constexpr (std::is_same_v<T, String>) return j.is_string();
  else if constexpr (std::is_same_v<T, BigInt>) return tagged(j, "$big");
  else if constexpr (std::is_same_v<T, Undefined>) return is_undef(j);
  else if constexpr (std::is_same_v<T, Null>) return j.is_null();
  else if constexpr (std::is_same_v<T, Value>) return true;
  else if constexpr (std::is_same_v<T, Float64Array>) return tagged(j, "$f64") || tagged(j, "$ta");
  else if constexpr (is_typed_array_v<T>) {
    // (a Node Buffer is a Uint8Array)
    return tagged(j, "$ta") && (j["$ta"] == typed_name<typename typed_tag<T>::type>() || (std::is_same_v<T, Uint8Array> && j["$ta"] == "Buffer"));
  }
  else if constexpr (is_optional_v<T>) return is_undef(j) || j.is_null() || matches<typename T::value_type>(j);
  else if constexpr (is_variant_v<T>) return variant_matches<T>(j);
  else if constexpr (is_array_v<T>) {
    // (the elements decide between number[] and number[][] in a union)
    if (!j.is_array()) return false;
    for (const auto& e : j)
      if (!matches<typename T::value_type>(e)) return false;
    return true;
  } else if constexpr (is_std_array_v<T> || is_tuple_v<T>) {
    if (!j.is_array() || j.size() != std::tuple_size_v<T>) return false;
    if constexpr (is_std_array_v<T>) {
      for (const auto& e : j)
        if (!matches<typename T::value_type>(e)) return false;
      return true;
    } else {
      return [&]<std::size_t... I>(std::index_sequence<I...>) {
        return (matches<std::tuple_element_t<I, T>>(j[I]) && ...);
      }(std::make_index_sequence<std::tuple_size_v<T>>{});
    }
  }
  else if constexpr (is_dict_v<T>) {
    // (the values decide between a record and an options object: { mu: 3 } is not a Record<string, number[]>)
    if (!plain_object(j)) return false;
    for (auto it = j.begin(); it != j.end(); ++it)
      if (it.key() != "$class" && !hidden_key(it.key()) && !matches<typename T::value_type>(it.value())) return false;
    return true;
  }
  else if constexpr (is_map_v<T>) return tagged(j, "$map");
  else if constexpr (is_set_v<T>) return tagged(j, "$set");
  else if constexpr (is_obj_v<T>) {
    using S = typename T::element_type;
    if (!plain_object(j)) return false;
    if constexpr (is_struct_v<S>) {
      // every required field of the struct (not optional, not a function) is a key of the object, and at least one
      // key is a field; other keys are allowed (an object of a wider type is still of this type, as in TS)
      S probe;
      bool ok = true, any = false;
      probe.js_fields([&](const char* k, const auto& m) {
        using M = bare_t<decltype(m)>;
        bool has = j.contains(k) && !is_undef(j[k]);
        if (has) any = true;
        // (a scalar field's value of another type: another alternative of the same keys)
        using MS = std::conditional_t<is_optional_v<M>, opt_value_t<M>, M>;
        // (an array field too: { values: number[] } of a dist and { values: number[][] } of a table, cmdscale)
        if constexpr (std::is_same_v<MS, double> || std::is_same_v<MS, String> || std::is_same_v<MS, bool> || is_array_v<MS>) {
          if (has && !(is_optional_v<M> && j[k].is_null()) && !matches<MS>(j[k])) ok = false;
        }
        if constexpr (!is_optional_v<M> && !is_function_v<M> && !std::is_same_v<M, Value>) {
          if (!has) ok = false;
        }
      });
      (void)any;
      return ok;
    }
    return true;
  } else return false;
}
template <class V>
bool variant_matches(const json& j) {
  return [&]<std::size_t... I>(std::index_sequence<I...>) {
    return (matches<std::variant_alternative_t<I, V>>(j) || ...);
  }(std::make_index_sequence<std::variant_size_v<V>>{});
}

template <class T>
T from_json(const json& j) {
  if constexpr (std::is_same_v<T, double>) return num(j);
  else if constexpr (std::is_same_v<T, bool>) {
    if (j.is_boolean()) return j.get<bool>();
    if (is_undef(j) || j.is_null()) return false;
    if (j.is_number()) return j.get<double>() != 0 && !js::fp::isnan(j.get<double>());
    if (j.is_string()) return !j.get<std::string>().empty();
    return true;
  }
  else if constexpr (std::is_same_v<T, String>) {
    // (an object where the type says a string, glmer's `family: { family, link }`: a type error, not a crash)
    if (!j.is_string()) throw TypeError("replay: not a string: " + j.dump().substr(0, 80));
    return j.get<std::string>();
  }
  else if constexpr (std::is_same_v<T, Undefined>) return undefined;
  else if constexpr (std::is_same_v<T, Null>) return nullptr;
  else if constexpr (std::is_same_v<T, BigInt>) return BigInt::from_string(j["$big"].get<std::string>());
  else if constexpr (std::is_same_v<T, Value>) {
    if (j.is_number() || tagged(j, "$n")) return Value(num(j));
    if (j.is_string()) return Value(j.get<std::string>());
    if (j.is_boolean()) return Value(j.get<bool>());
    if (j.is_null()) return Value(Null{});
    if (is_undef(j)) return Value();
    if (tagged(j, "$f64")) return Value(from_json<Float64Array>(j));
    if (tagged(j, "$ta")) {
      // (the bytes of a file: a Uint8Array or a Node Buffer; another kind of typed array in a dynamic value has no
      // counterpart here)
      if (j["$ta"] == "Uint8Array" || j["$ta"] == "Buffer") return Value(from_json<Uint8Array>(j));
      // (another typed array of numbers, an Int32Array in a fit's recorded state: its numbers as a Float64Array, which
      // they fit exactly; a cast to the declared typed array converts it. A BigInt64Array would lose its values.)
      if (j["$ta"] != "BigInt64Array" && j["$ta"] != "BigUint64Array") {
        std::vector<double> v;
        for (const auto& e : j["v"]) v.push_back(num(e));
        return Value(Float64Array(v));
      }
      throw Unsupported("replay: a " + j["$ta"].get<std::string>() + " in a dynamic value");
    }
    if (j.is_array()) return Value(from_json<Array<Value>>(j));
    if (j.is_object()) return Value(from_json<Dict<Value>>(j));
    throw Unsupported("replay: value " + j.dump().substr(0, 80));
  } else if constexpr (std::is_same_v<T, Float64Array>) {
    // (a typed array of another kind, where the declared type is number[] | Float64Array: its numbers)
    if (!tagged(j, "$f64") && !tagged(j, "$ta")) throw TypeError("replay: expected a Float64Array");
    std::vector<double> v;
    for (const auto& e : j[tagged(j, "$f64") ? "$f64" : "v"]) v.push_back(num(e));
    return Float64Array(std::move(v));
  } else if constexpr (is_typed_array_v<T>) {
    std::vector<double> v;
    for (const auto& e : j["v"]) v.push_back(num(e));
    return T(v);
  } else if constexpr (is_optional_v<T>) {
    // (null into an optional that can hold js::Null is that null, not undefined)
    if constexpr (variant_has_null_v<typename T::value_type>) {
      if (j.is_null()) return typename T::value_type(Null{});
    }
    if (j.is_null()) null_lost() = true;
    if (is_undef(j) || j.is_null()) return std::nullopt;
    return from_json<typename T::value_type>(j);
  } else if constexpr (is_variant_v<T>) {
    return variant_from_json<T>(j);
  } else if constexpr (is_array_v<T>) {
    using E = typename T::value_type;
    std::vector<E> v;
    // (a typed array where the declared type is any array-like, ArrayLike<unknown>: its numbers, not the tag's object)
    if (tagged(j, "$f64") || (tagged(j, "$ta") && j["$ta"] != "BigInt64Array" && j["$ta"] != "BigUint64Array")) {
      for (const auto& e : j[tagged(j, "$f64") ? "$f64" : "v"]) v.push_back(from_json<E>(e));
      return T(std::move(v));
    }
    for (const auto& e : j) v.push_back(from_json<E>(e));
    return T(std::move(v));
  } else if constexpr (is_std_array_v<T>) {
    T out{};
    for (std::size_t i = 0; i < out.size() && i < j.size(); ++i) out[i] = from_json<typename T::value_type>(j[i]);
    return out;
  } else if constexpr (is_tuple_v<T>) {
    return [&]<std::size_t... I>(std::index_sequence<I...>) {
      return T(from_json<std::tuple_element_t<I, T>>(I < j.size() ? j[I] : undefined_json())...);
    }(std::make_index_sequence<std::tuple_size_v<T>>{});
  } else if constexpr (is_dict_v<T>) {
    T d;
    for (auto it = j.begin(); it != j.end(); ++it) {
      if (it.key() == "$class") continue;
      // (a recorded symbol property, the state attachState kept with a data frame: a hidden property, not a column)
      if (hidden_key(it.key())) dict_props(d).ref(it.key()) = from_json<Value>(it.value());
      else d.ref(it.key()) = from_json<typename T::value_type>(it.value());
    }
    return d;
  } else if constexpr (is_set_v<T>) {
    T s;
    for (const auto& e : j["$set"]) s.add(from_json<typename T::value_type>(e));
    return s;
  } else if constexpr (is_map_v<T>) {
    using KV = decltype(std::declval<T>().entries().vec()[0]);
    using K = bare_t<std::tuple_element_t<0, bare_t<KV>>>;
    using V = bare_t<std::tuple_element_t<1, bare_t<KV>>>;
    T m;
    for (const auto& e : j["$map"]) m.set(from_json<K>(e[0]), from_json<V>(e[1]));
    return m;
  } else if constexpr (is_obj_v<T>) {
    using S = typename T::element_type;
    if (j.is_null() || is_undef(j)) return nullptr;
    if constexpr (is_struct_v<S>) {
      // (an array in the place of an options object, `rnorm(1, 0, [1, 2])`)
      if (!j.is_object()) throw TypeError("replay: not an object: " + j.dump().substr(0, 80));
      auto o = make<S>();
      std::vector<std::string> known;
      o->js_fields([&](const char* k, auto& field) {
        using FT = bare_t<decltype(field)>;
        known.push_back(k);
        const bool given = j.contains(k) && !is_undef(j[k]);
        if constexpr (!is_optional_v<FT> && !std::is_same_v<FT, Value> && !is_function_v<FT>) {
          if (!given) missing_fields().push_back(k);
        }
        if (j.contains(k)) field = from_json<FT>(j[k]);
      });
      for (auto it = j.begin(); it != j.end(); ++it) {
        if (it.key() == "$class" || std::find(known.begin(), known.end(), it.key()) != known.end()) continue;
        o->js_extra_keys.push_back(it.key());
        if constexpr (has_extra<S>::value) o->js_extra.ref(it.key()) = from_json<Value>(it.value());
      }
      return o;
    } else {
      throw Unsupported("replay: object of a non-struct type");
    }
  } else if constexpr (is_function_v<T>) {
    if (is_undef(j) || j.is_null()) throw TypeError("replay: a function is missing");
    throw Unsupported("replay: function argument");
  } else {
    throw Unsupported("replay: argument type");
  }
}

template <class T>
json to_json(const T& v) {
  using X = bare_t<T>;
  if constexpr (std::is_same_v<X, double>) return num_json(v);
  else if constexpr (std::is_same_v<X, bool>) return json(v);
  else if constexpr (std::is_same_v<X, std::vector<bool>::reference> || std::is_same_v<X, std::vector<bool>::const_reference>) return json(static_cast<bool>(v));
  else if constexpr (std::is_same_v<X, String>) return json(v);
  else if constexpr (std::is_same_v<X, Undefined>) return undefined_json();
  else if constexpr (std::is_same_v<X, Null>) return json(nullptr);
  else if constexpr (std::is_same_v<X, BigInt>) return json{{"$big", v.to_string()}};
  else if constexpr (std::is_same_v<X, Value>) return std::visit([](const auto& a) { return to_json(a); }, v.v);
  else if constexpr (std::is_same_v<X, Opaque>) return json{{"@@function", true}};
  else if constexpr (std::is_same_v<X, Float64Array>) {
    json a = json::array();
    for (std::size_t i = 0; i < v.size(); ++i) a.push_back(num_json(v.data()[i]));
    return json{{"$f64", a}};
  } else if constexpr (is_typed_array_v<X>) {
    json a = json::array();
    for (std::size_t i = 0; i < v.size(); ++i) a.push_back(num_json(v.at_index(i)));
    return json{{"$ta", typed_name<typename typed_tag<X>::type>()}, {"v", a}};
  } else if constexpr (is_optional_v<X>) {
    return v ? to_json(*v) : undefined_json();
  } else if constexpr (is_variant_v<X>) {
    return std::visit([](const auto& a) { return to_json(a); }, v);
  } else if constexpr (is_array_v<X>) {
    json a = json::array();
    for (const auto& e : v.vec()) a.push_back(to_json(e));
    return a;
  } else if constexpr (is_std_array_v<X>) {
    json a = json::array();
    for (const auto& e : v) a.push_back(to_json(e));
    return a;
  } else if constexpr (is_tuple_v<X>) {
    json a = json::array();
    std::apply([&](const auto&... e) { (a.push_back(to_json(e)), ...); }, v);
    return a;
  } else if constexpr (is_dict_v<X>) {
    json o = json::object();
    for (const auto& k : v.keys()) if (!is_symbol_key(k)) o[k] = to_json(v.get(k));
    return o;
  } else if constexpr (is_set_v<X>) {
    json a = json::array();
    for (const auto& e : v.values()) a.push_back(to_json(e));
    return json{{"$set", a}};
  } else if constexpr (is_map_v<X>) {
    json a = json::array();
    for (const auto& e : v.entries()) a.push_back(json::array({to_json(std::get<0>(e)), to_json(std::get<1>(e))}));
    return json{{"$map", a}};
  } else if constexpr (is_obj_v<X>) {
    if (!v) return json(nullptr);
    using S = typename X::element_type;
    if constexpr (is_struct_v<S>) {
      json o = json::object();
      v->js_fields([&](const char* k, const auto& f) {
        if (!is_undefined(f) && std::find(v->js_hidden.begin(), v->js_hidden.end(), k) == v->js_hidden.end()) o[k] = to_json(f);
      });
      if constexpr (has_extra<S>::value) {
        for (const auto& k : v->js_extra.keys())
          if (!o.contains(k) && !is_symbol_key(k) && std::find(v->js_hidden.begin(), v->js_hidden.end(), k) == v->js_hidden.end()) o[k] = to_json(v->js_extra.get(k));
      }
      return o;
    } else {
      return json{{"$opaque", 1}};
    }
  } else if constexpr (is_function_v<X>) {
    return json{{"$fn", 1}};
  } else if constexpr (std::is_same_v<X, Caught>) {
    return json{{"name", v.name}, {"message", v.message}};
  } else {
    return json{{"$opaque", 1}};
  }
}

template <class T>
T arg(const json& args, std::size_t i) {
  if (i >= args.size()) return from_json<T>(undefined_json());
  return from_json<T>(args[i]);
}
// A rest parameter: the arguments from i on
template <class T>
T rest(const json& args, std::size_t i) {
  using E = typename T::value_type;
  std::vector<E> v;
  for (std::size_t k = i; k < args.size(); ++k) v.push_back(from_json<E>(args[k]));
  return T(std::move(v));
}

}  // namespace js::replay
