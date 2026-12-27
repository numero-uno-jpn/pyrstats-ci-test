// The C++ interface: the kinds of arguments and results, errors, warnings, callbacks, threads. Expected values: R 4.5.2.
#include <cmath>
#include <cstdio>
#include <string>
#include <thread>
#include <vector>

#include <rstats/rstats.hpp>

static int failures = 0, checks = 0;
static void check(bool ok, const char* what, int line) {
  ++checks;
  if (!ok) ++failures, std::printf("FAILED line %d: %s\n", line, what);
}
#define CHECK(x) check((x), #x, __LINE__)
static bool near(double a, double b, double tol = 1e-9) { return std::fabs(a - b) <= tol * std::fmax(1, std::fabs(b)); }
template <class E, class F>
static std::string thrown(F f) {
  try {
    f();
  } catch (const E& e) {
    return e.what();
  }
  return "";
}

static void run() {
  using namespace rstats;
  CHECK(rstats_abi_version() == RSTATS_ABI_VERSION);

  const std::vector<double> x{5.1, 4.9, 6.2, 5.8}, y{6.0, 6.4, 7.1, 6.8};
  // overloads: samples, options in the place of y, a formula
  const auto t = t_test(x, y, {.var_equal = true});
  CHECK(near(t.p_value(), 0.031772844036029, 1e-9));
  CHECK(near(t.statistic(), -2.785326185214572));
  CHECK(t.parameter() == 6);
  CHECK(t.estimate().size() == 2 && near(t.estimate()[0], 5.5));
  CHECK(t.method() == "\tTwo Sample t-test" || t.method() == " Two Sample t-test");
  CHECK(t_test(x, {.mu = 5}).estimate().size() == 1);
  CHECK(t_test(x).p_value() < 0.001);
  const DataFrame d{{"v", {5.1, 4.9, 6.2, 5.8, 6.0, 6.4, 7.1, 6.8}}, {"g", {"a", "a", "a", "a", "b", "b", "b", "b"}}};
  CHECK(t_test("v ~ g", d, {.var_equal = true}).p_value() == t.p_value());
  // containers: ints, std::array, a C array, a pointer with a length
  const std::vector<int> ints{1, 2, 3, 4, 6};
  const std::array<double, 5> arr{1, 2, 3, 4, 6};
  const double raw[] = {1, 2, 3, 4, 6};
  CHECK(t_test(ints).statistic() == t_test(arr).statistic() && t_test(raw).statistic() == t_test(Numbers(raw, 5)).statistic());

  // scalars and arrays
  CHECK(near(pnorm(1.96), 0.97500210485178, 1e-14));
  CHECK(pnorm({-1, 0, 1}).size() == 3 && pnorm({-1, 0, 1})[1] == 0.5);
  CHECK(pnorm(1) == pnorm(1.0));
  CHECK(near(qnorm(0.975), 1.95996398454005, 1e-14));
  CHECK(p_adjust({0.01, 0.02, 0.03}, "bonferroni")[2] == 0.09);
  CHECK(p_adjust({0.01, 0.02, 0.03}, PAdjustOptions{.method = "BH"})[0] == 0.03);

  // the generator of R
  set_seed(42);
  const auto r = rnorm(3);
  CHECK(near(r[0], 1.37095844714667, 1e-13) && near(r[1], -0.564698171396089, 1e-13) && near(r[2], 0.363128411337339, 1e-13));

  // a fit given to other functions; matrices; the dynamic access
  const DataFrame m{{"y", {4.17, 5.58, 5.18, 6.11, 4.50, 4.81}}, {"a", {1, 2, 3, 4, 5, 6}}, {"b", {2, 1, 4, 3, 7, 5}}};
  const auto fit = lm("y ~ a + b", m);
  CHECK(fit.coefficients().size() == 3 && fit.coef_names()[1] == "a");
  CHECK(fit.x().size() == 6 && fit.x()[0].size() == 3);
  const auto p = predict(fit, DataFrame{{"a", {7}}, {"b", {6}}}, {.interval = "confidence"});
  CHECK(p.lwr() && (*p.lwr())[0] < p.fit()[0] && p.fit()[0] < (*p.upr())[0]);
  CHECK(!predict(fit, DataFrame{{"a", {7}}, {"b", {6}}}).lwr());
  CHECK(fit.field<double>("rss") == fit.rss() && fit.type_name() == "LmFormulaResult");
  CHECK(call("lm", {"y ~ a + b", m}).field<std::vector<double>>("coefficients") == fit.coefficients());
  CHECK(lm(std::vector<std::vector<double>>{{1, 2}, {2, 1}, {3, 5}, {4, 3}}, {1, 2, 3, 5}).coefficients().size() == 3);

  // missing values: NaN, an empty optional
  std::vector<std::optional<std::string>> g{"a", "a", "b", "b", std::nullopt, "b", "a"};
  const auto miss = t_test("v ~ g", DataFrame{{"v", {1, 2, 4, NAN, 5, 6, 3}}, {"g", g}});
  CHECK(miss.estimate()[0] == 2 && miss.estimate()[1] == 5);

  // errors, warnings
  CHECK(!thrown<Error>([&] { t_test({1}); }).empty());
  CHECK(thrown<Error>([&] { lm("y ~ nothing", m); }).find("nothing") != std::string::npos);
  CHECK(thrown<Error>([&] { call("no_such_function", {}); }).find("no_such_function") != std::string::npos);
  CHECK(thrown<Error>([&] { fit.field("nothing"); }).find("nothing") != std::string::npos);
  std::vector<Warning> seen;
  on_warning([&](const Warning& w) { seen.push_back(w); });
  wilcox_test({1, 1, 2, 3}, {2, 3, 4, 5});
  chisq_test(std::vector<std::vector<double>>{{1, 2}, {3, 4}});
  CHECK(!seen.empty());
  on_warning(nullptr);

  // functions: given to the library, their exceptions, returned by it
  const auto o = optim({-1.2, 1}, [](const std::vector<double>& v) { return 100 * std::pow(v[1] - v[0] * v[0], 2) + std::pow(1 - v[0], 2); }, {.method = "BFGS"});
  CHECK(near(o.par()[0], 1, 1e-3) && near(o.par()[1], 1, 1e-3));
  struct Mine : std::exception {
    const char* what() const noexcept override { return "mine"; }
  };
  CHECK(thrown<Mine>([&] { optim({1, 1}, [](const std::vector<double>&) -> double { throw Mine(); }); }) == "mine");
  const auto F = ecdf({1, 2, 3, 4});
  CHECK(F(2.5).as<double>() == 0.5);

  // results outlive what they were made from
  std::vector<double> kept;
  {
    const auto f = lm("y ~ a", DataFrame{{"y", {1, 2, 3, 5}}, {"a", {1, 2, 3, 4}}});
    kept = f.residuals();
  }
  CHECK(kept.size() == 4);

  // d and D are two options
  std::vector<double> series;
  for (int i = 0; i < 48; ++i) series.push_back(20 + 5 * std::sin(i * 1.5707963) + 0.1 * i + ((i * 7) % 5) * 0.3);
  // Lists and arrays where another overload takes a matrix or a string
  const std::vector<double> u{1, 2, 3, 4}, w{2, 4, 5, 9};
  CHECK(near(cov(u, w), 11.0 / 3));
  CHECK(near(cov({1, 2, 3, 4}, {2, 4, 5, 9}), 11.0 / 3));
  const std::vector<std::vector<double>> a{{2, 1}, {1, 3}};
  const std::vector<double> b{3, 5};
  CHECK(near(solve(a, b)[1], 1.4));
  CHECK(near(solve(a, {3, 5})[0], 0.8));
  CHECK(solve(a, a)[0][1].as<double>() == 0);
  CHECK(kernel({0.5, 0.25}).name() == "unknown");
  // {} for an argument that must be given is an empty array
  CHECK(near(make_arima({0.6}, {0.3}, {}).pn()[0][1], 0.3));
  // Options of several values
  CHECK(near(approx(u, w, {.xout = {1.5, 2.5}}).y()[1], 4.5));
  CHECK(near(approx(u, w, {.xout = 1.5}).y()[0], 3));
  CHECK(near(approx(u, w, {.xout = b}).y()[0], 5));
  CHECK(chol(std::vector<std::vector<double>>{{1, 1}, {1, 1}}, {.pivot = true}).has_field("rank"));

  const auto only_d = auto_arima(series, {.d = 1});
  CHECK(only_d.arma()[5] == 1);  // (p, q, P, Q, period, d, D)
  CHECK(thrown<Error>([&] { auto_arima(series, {.d = -1}); }) == "'d' must not be negative");
  CHECK(thrown<Error>([&] { auto_arima(series, {.D = -1}); }) == "'D' must not be negative");

  // a type that depends on the arguments; the text of a grid has its intervals
  const EmmGrid grid = emmeans(lm("v ~ g", d), "g");
  CHECK(format(grid).find("lower CL") != std::string::npos);

  // threads
  std::vector<std::thread> threads;
  std::vector<double> got(8);
  for (int i = 0; i < 8; ++i)
    threads.emplace_back([&, i] {
      for (int k = 0; k < 50; ++k) got[i] = lm("y ~ a + b", m).rss();
    });
  for (auto& th : threads) th.join();
  for (double v : got) CHECK(v == fit.rss());

}

int main() {
  try {
    run();
  } catch (const std::exception& e) {
    ++failures;
    std::printf("stopped by an exception: %s\n", e.what());
  }
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures != 0;
}
