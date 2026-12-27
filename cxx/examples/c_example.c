/* The same library from C alone. */
#include <stdio.h>
#include <rstats/rstats.h>

int main(void) {
  const double x[] = {5.1, 4.9, 6.2, 5.8}, y[] = {6.0, 6.4, 7.1, 6.8};
  rstats_value *a = rstats_numbers(x, 4), *b = rstats_numbers(y, 4), *options = rstats_dict(), *yes = rstats_bool(1);
  rstats_dict_set(options, "var_equal", 9, yes);
  const rstats_value* args[] = {a, b, options};
  rstats_outcome* o = rstats_call("t_test", args, 3);
  int status = 0;
  if (rstats_error(o)) {
    fprintf(stderr, "%s\n", rstats_error(o));
    status = 1;
  } else {
    double p = 0;
    rstats_value *r = rstats_result(o), *f = rstats_field(r, "p_value");
    rstats_get_number(f, &p);
    printf("p = %.17g\n", p);
    rstats_value_free(f);
    rstats_value_free(r);
  }
  rstats_outcome_free(o);
  rstats_value_free(a), rstats_value_free(b), rstats_value_free(options), rstats_value_free(yes);
  return status;
}
