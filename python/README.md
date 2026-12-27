# pyrstats

R's statistics in Python: tests, regression and mixed models, survival, time series, multivariate methods, meta-analysis,
distributions and random numbers. The functions are those of [rStats.js](https://github.com/numero-uno-jpn/rStats.js),
converted to C++, and give the same numbers. R is not needed.

```python
import pyrstats as rs

r = rs.t_test([5.1, 4.9, 6.2, 5.8, 6.0], [6.0, 6.4, 7.1, 6.8, 7.7], var_equal=True)
r.p_value          # 0.014701629353731503
r.conf_int         # array([-2.09311156, -0.30688844])
r.to_dict()        # everything, as a dict

fit = rs.lm("y ~ x + g", df)              # a pandas DataFrame, or a dict of columns
rs.predict(fit, new_data, interval="confidence").lwr

rs.set_seed(42)
rs.rnorm(3)    # as R: array([ 1.37095845, -0.56469817,  0.36312841])

rs.optim([-1.2, 1], lambda p: 100 * (p[1] - p[0] ** 2) ** 2 + (1 - p[0]) ** 2).par
rs.read_csv("data.csv")
```

## Names

The names are rStats.js's in Python's form: `tTest(x, y, { varEqual: true })` is `t_test(x, y, var_equal=True)`, and the
field `pValue` is `p_value`. `help(rs.t_test)` has the documentation. A name that is a Python keyword ends in `_`
(`lambda_`). Exceptions:

| rStats.js | Python | |
|---|---|---|
| `anova` / `Anova` | `anova` / `car_anova` | the second is the `car` package's |
| `icc` / `ICC` | `icc` / `psych_icc` | the second is the `psych` package's |
| `RNGkind` | `rng_kind` | |
| `SSlogis`, `SSfpl`, ... | `ss_logis`, `ss_fpl`, ... | |
| `seSpPPVNPV` | `se_sp_ppv_npv` | |

`rs.sum`, `rs.range`, `rs.format` and `rs.print` have the names of Python's own functions: use
`import pyrstats as rs`, not `from pyrstats import *`. The functions are also in modules by subject, to be
imported by name: `from pyrstats.tests import t_test` (`regression`, `mixed`, `timeseries`, `formatting`, ...).

## What to know

- **Missing values**: `None`, `NaN` and pandas' `NA` are missing in numbers and labels. Where only `True` and `False` are
  accepted, a missing value is a `TypeError`.
- **Options**: an option that is `None` is left out (its default applies), except where the documentation gives `null` a
  meaning. An unknown option is a `TypeError`.
- **Numbers** are `float`, counts included. A function you pass (`tsCV`'s forecast, `arimaSim`'s generator) gets its
  counts as `float` too: `int(n)`.
- **Results** keep the C++ object: pass a fit itself to the functions that take one, not its `to_dict()`, which is slower
  and which some functions refuse.
- **Errors**: `ValueError` for data and arguments a function cannot use, `TypeError` for a wrong type. An exception in a
  function you pass comes out as it is.
- **Warnings** are given with `warnings.warn` as `pyrstats.RStatsWarning`, and are in `result.warnings` where R keeps them.
- **Files**: `read_csv`, `read_xlsx`, `read_sav` and the others take a path, bytes or an open file; a string with a line
  break is the text itself.
- **Threads**: calls run one at a time.

The differences from rStats.js that remain are listed in `port/manual/KNOWN_DIFFERENCES.md` of the source repository.

## Requirements

Windows (x64 or ARM64), Linux (x86_64 or ARM64; checked with glibc 2.28 and 2.39) or macOS on Apple silicon (checked
with macOS 15), Python 3.11 or later, numpy. On Linux and macOS
the last digits can differ from Windows, as the C library's power function does.
