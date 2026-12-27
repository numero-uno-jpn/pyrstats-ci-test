// The first steps: a test, a regression from a data frame, distributions.
#include <iostream>
#include <vector>

#include <rstats/distributions.hpp>
#include <rstats/format.hpp>
#include <rstats/regression.hpp>
#include <rstats/tests.hpp>

int main() {
  std::vector<double> x{5.1, 4.9, 6.2, 5.8}, y{6.0, 6.4, 7.1, 6.8};

  auto test = rstats::t_test(x, y, {.var_equal = true});
  std::cout << "p = " << test.p_value() << ", 95% CI " << test.conf_int()[0] << " to " << test.conf_int()[1] << "\n\n";
  std::cout << rstats::format(test) << "\n";

  rstats::DataFrame data{
      {"weight", {4.17, 5.58, 5.18, 6.11, 4.50, 4.81, 4.17, 4.41, 3.59}},
      {"dose", {1, 2, 3, 4, 5, 6, 7, 8, 9}},
      {"group", {"a", "b", "c", "a", "b", "c", "a", "b", "c"}},
  };
  auto fit = rstats::lm("weight ~ dose + group", data);
  std::cout << rstats::format(fit) << "\n";
  for (std::size_t i = 0; i < fit.coef_names().size(); ++i) std::cout << fit.coef_names()[i] << ": " << fit.coefficients()[i] << "\n";

  std::cout << "\npnorm(1.96) = " << rstats::pnorm(1.96) << "\n";
  for (double p : rstats::pnorm({-1, 0, 1}, {.lower_tail = false})) std::cout << p << " ";
  std::cout << "\n";
}
