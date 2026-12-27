# Getting started with rstats in C++

rstats gives C++ programs the statistics of R: tests, regression and mixed models, survival analysis, meta-analysis,
distributions and more, 944 functions in all. It is a compiled library with typed headers. R is not needed.

> Prototype. Only Windows x64 has been built so far, and names may still change.

## Set up

The package is a folder with `include`, `lib` and `bin`. With CMake:

```cmake
find_package(rstats REQUIRED)
target_link_libraries(my_program PRIVATE rstats::rstats)
```

```
cmake -B build -DCMAKE_PREFIX_PATH=<the folder of rstats>
```

On Windows, `rstats.dll` must be next to your program or on the `PATH` ([examples/CMakeLists.txt](../examples/CMakeLists.txt)
copies it there). The headers need C++17. The examples here use C++20, whose `{.name = value}` writes options in place.

## A first test

```cpp
#include <iostream>
#include <vector>
#include <rstats/format.hpp>
#include <rstats/tests.hpp>

int main() {
  std::vector<double> x{5.1, 4.9, 6.2, 5.8}, y{6.0, 6.4, 7.1, 6.8};
  auto r = rstats::t_test(x, y, {.var_equal = true});
  std::cout << r.p_value() << "\n";          // 0.0317728
  std::cout << rstats::format(r) << "\n";    // the text that R's print gives, or close to it
}
```

- The functions have R's names with underscores: `t.test` is `t_test`, `p.adjust` is `p_adjust`.
- Samples can be a `std::vector`, a `std::array`, a C array, a list `{1, 2, 3}` or anything else with `data()` and `size()`.
- What a function returns is an object whose fields are functions: `r.p_value()`, `r.conf_int()[0]`.
- In C++17, set the options one by one: `rstats::TTestOptions o; o.var_equal = true;`.

Include the header of the subject you use (`tests.hpp`, `regression.hpp`, `mixed.hpp`, `distributions.hpp`, ...).
`rstats/rstats.hpp` has them all and takes longer to compile.

## Data frames and models

```cpp
rstats::DataFrame data{
    {"weight", {4.17, 5.58, 5.18, 6.11, 4.50, 4.81}},
    {"dose", {1, 2, 3, 4, 5, 6}},
    {"group", {"a", "b", "a", "b", "a", "b"}},
};
auto fit = rstats::lm("weight ~ dose + group", data);
fit.coefficients();                                  // std::vector<double>
rstats::anova(fit);                                  // a fit is given to other functions as it is
rstats::predict(fit, rstats::DataFrame{{"dose", {7}}, {"group", {"a"}}}, {.interval = "confidence"});
```

A formula is written as in R.

## Missing values

A missing number is `NaN`. In a column of strings or bools, use `std::optional`:

```cpp
std::vector<std::optional<std::string>> group{"a", std::nullopt, "b"};
```

A field that a result may not have is a `std::optional` too: `if (auto upper = p.upr()) ...`.

## Errors and warnings

What R reports as an error is thrown as an `rstats::Error`, whose `what()` is the message. Warnings go to the standard
error output. To handle them yourself:

```cpp
rstats::on_warning([](const rstats::Warning& w) { log(w.source + ": " + w.message); });
```

## Your own functions

```cpp
auto best = rstats::optim({-1.2, 1}, [](const std::vector<double>& p) {
  return 100 * std::pow(p[1] - p[0] * p[0], 2) + std::pow(1 - p[0], 2);
}, {.method = "BFGS"});
```

An exception that your function throws ends the call and arrives where you called `optim`.

## Results that differ in type

- Some functions return one of two types, depending on the arguments. Name the one you expect:
  `rstats::EmmGrid g = rstats::emmeans(fit, "group");`
- `rstats::Value` holds any value: `v.as<double>()`, `v.field("name")`, `v[0]`.
- `rstats::call("t_test", {x, y})` calls any function by its name.

## Threads

You may call the library from several threads. The calls run one after another.

## From other languages

`rstats/rstats.h` is a plain C interface of about 40 functions, for C and for any language that can call C. See
[examples/c_example.c](../examples/c_example.c).
