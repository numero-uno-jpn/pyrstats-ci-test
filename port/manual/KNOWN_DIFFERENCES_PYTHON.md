# Known differences of the Python package

The recorded calls that the C++ replay passes and the Python replay (`tools/python/check.mjs`) does not, with the reason.
Those that both have are in KNOWN_DIFFERENCES.md. rStats.js 1.49.2, Windows ARM64. Written by hand.

| Function | Calls | Reason |
|---|---|---|
| `models/metaAnalysis/predictRma` | 18 | `newmods` with the empty string as a missing value among numbers: Python refuses a string there; give None or NaN |
| `multivariate/hclust/hclust` | 8 | a `dist` object without its required fields (`diag`): the JS does not read them, Python asks for them |
| `timeseries/stl/nsdiffs` | 8 | the required option `frequency` left out: Python raises a TypeError |
| `descriptive/cov/cov`, `htest/propTest/propTest`, `htest/rankTests/friedmanTest`, `htest/rankTests/quadeTest` | 2 each | called as a callback of a Set, whose third argument is the Set: not possible in Python |
| `models/lm/predict`, `models/glm/glmPredict` | 2 each | a null in place of a row of `newdata`: Python refuses it |
| `multivariate/lda/lda` | 3 | a missing label in the grouping: the JS leaves the row out, Python raises an error; `na_action="omit"` leaves it out |
| `linalg/lu/prcomp` | 1 | a matrix object (`rows`, `cols`, `values`) where a list of rows or an array is declared |
| `models/glmNb/glmNbAnova` | 1 | an argument that is not a fit of glmNb: both refuse it, with another message |
| `plot/meta/forestPlotData` | 1 | a field `q` of another kind of meta-analysis (an array where a number is declared) |
| `timeseries/ets/forecastEts` | 1 | simulated limits without a seed |
