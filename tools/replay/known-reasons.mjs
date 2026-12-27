#!/usr/bin/env node
// Writes the reasons found so far into port/manual/KNOWN_DIFFERENCES.md (its Reason column), for the functions whose
// remaining differences were traced to a cause that is not a conversion defect to fix. A reason here is a finding,
// not a guess: each names what was checked. Run after `node tools/replay/known.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const file = path.join(repo, 'port/manual/KNOWN_DIFFERENCES.md');

const CACHED_MODEL = 'state: the model is cached on the fit (attachState in emmModelOf) and keeps the name of the function that built it first ("emmeans" in the tests); a replayed call builds its own, so model.fn names the function called';
const TYPE_LIE = 'TS type lie: the value is not of its declared type (`as unknown as`), which the C++ types cannot hold';
const BAD_ARGS = 'arguments not of their declared TS types, passed on purpose by tests of the input checks (a string for a number, a number for a string, a matrix for a dist object, an object missing required fields): the C++ signature cannot take them, so the replay cannot decode the call (replay: not a number / no union alternative matches / a JSON type error), where the JS reaches its own check';
const NON_NULL = 'a non-null assertion (`x!`) on a value that is null at run time: the C++ type, made from the TS type without null, cannot hold the null';
const ROUNDING_CHOICE = 'a result chosen by rounding noise: the criterion being optimized is flat (every candidate fits exactly), so a last-bit difference in it picks another candidate';
const OOR_TYPEERROR = 'the JS fails with a TypeError reading a property of undefined (an element past the end of a series too short for the lags); the C++ reads the hole of an array (an empty array) there and fails later with another error';
const UNDEF_IN_NUMBERS = 'undefined in a number[] (a value read past the end of an empty input): a C++ number array holds NaN there';
const MAP_AS_VALUE = 'a Map given as an unknown value (format(new Map(...))): js::Value holds no Map the formatter can walk';
const RECORD_OLDER = 'recorded before a later change of rStats.js: the current source, run with node, gives the C++ result (the trace keeps the older one)';
const X64_TIMEOUT = 'the x64 build runs under emulation on the ARM64 machine of the replay: the whole file passes its timeout; the ARM64 build gives all its calls the recorded results';
const NULL_AS_UNDEFINED = 'null given where the TS type has undefined but not null (an optional parameter or field): the JS rejects the null, the C++ optional holds both as empty and takes the default';
const BOOL_TRUTHINESS = 'a number or null given for a boolean option: the replay reads it by truthiness (a C++ bool cannot hold 1 or null), where the JS rejects it';
const NOT_RECORDABLE = 'the arguments cannot be recorded as they were';
const ARRAY_STATE = 'state kept with a matrix (attachState on an array, under a symbol: the scaled covariance of vcovHC / vcovCL, sandwich.ts:275): the recorder writes the elements of an array only, so the replayed matrix comes without it; node, given the recorded matrix without the state, gives the C++ result';
const EVAL_ORDER = 'evaluation order of arguments: C++ (the MSVC ABI) evaluates a call\'s arguments right to left; where two arguments both throw, another error comes first';
const NON_INDEX_KEY = 'a fractional index (nCond 0.5): the JS writes and reads e[0.5], e[1.5] ... as named properties of the array (cssResiduals, arima.ts:494-498); a C++ array holds index elements only (js::Array::ref: unsupported)';
const RECORD_LOSES = 'the record of the arguments loses what the call had: the current JS, given the recorded arguments, gives the C++ result (a locale made by localeJa() or defineLocale is recorded as its plain fields)';
const REQUIRED_NAN = 'a NaN given for a required numeric option: the JS refuses it in checkOptions (R\'s NA), the C++ cannot tell it from the option left out (a required number left out holds NaN) and refuses it at the function\'s own check, with its message';
const NO_ENCODING = 'an encoding the C++ TextDecoder does not have (it has utf-8, windows-1252, shift_jis, euc-jp, utf-16le / utf-16be and iso-2022-jp; the others need large tables)';
const HANDLER_STATE ='global state of an earlier call: the handler set by a previous test (the record returns it, a function); a replayed process starts without one';
const reasons = {
  'models/nls/nlsConfint': X64_TIMEOUT,
  'timeseries/tseries/terasvirtaTest': OOR_TYPEERROR,
  'numerics/interp/hermiteInterp': UNDEF_IN_NUMBERS,
  'descriptive/missing/naOmit': RECORD_OLDER,
  'models/emmeans/emmeans': CACHED_MODEL,
  'models/emmeans/emtrends': CACHED_MODEL,
  'models/emmGrid/refGrid': CACHED_MODEL,
  'timeseries/stl/stl': `${BAD_ARGS}: sDegree / tDegree / lDegree given as the strings "0" and "1"`,
  'models/coxme/coxme': `${BAD_ARGS}: data columns of numbers given as strings`,
  'models/metaAnalysis/rma': `${BAD_ARGS}: numbers given as strings ("44", "1")`,
  'meta/rmaMv/rmaMv': `${BAD_ARGS}: a data column holding a matrix (dmat), an R that is not a named list`,
  'meta/rmaMvProfile/profileRmaMv': `${BAD_ARGS}: the fit's data has a column holding a matrix (dmat)`,
  'meta/rmaRobust/predictRmaMv': `${BAD_ARGS}: the fit's data has a column holding a matrix (dmat)`,
  'models/competingRisks/crr': `${BAD_ARGS}: a null in a vector of groups declared without null`,
  'models/survSplit/tmerge': BAD_ARGS,
  'multivariate/hclust/hclust': `${BAD_ARGS}: a matrix where a dist object is declared`,
  'linalg/solve/rcond': `${BAD_ARGS}: uplo given as a number`,
  'multivariate/mjca/mjca': BAD_ARGS,
  'models/lmerTest/lmerSummary': `${BAD_ARGS}: options that are not an object`,
  'models/lmerTest/lmerContest': `${BAD_ARGS}: options that are not an object, a ddf of another type`,
  'models/lmerAnova/lmerAnova': `${BAD_ARGS}: options that are not an object`,
  'models/mixedPredict/lmerPredict': `${BAD_ARGS}: newdata that is not a data frame`,
  'models/mixedSimulate/simulateLmer': `${BAD_ARGS}: a seed given as a string`,
  'models/rmst2/rmst2': `${BAD_ARGS}: numbers given as strings, covariateNames given as a string`,
  'multivariate/ca/ca': `${BAD_ARGS}: a row or column name of another type`,
  'descriptive/pivot/pivotLonger': `${NON_NULL}: \`keys[k][j]!\` of a key that is null (pivot.ts:352); ${BAD_ARGS}`,
  'meta/rmaGlmm/rmaGlmm': `${TYPE_LIE}: rows of objects passed as a DataFrame (\`rows as unknown as DataFrame\`, rmaGlmm.ts:426, 437)`,
  'timeseries/stl/ocsbTest': `${UNDEF_IN_NUMBERS}: \`f.coefTable.tValue[L + 1]!\` with lagOrder -1 (stl.ts:648), statistic undefined in the JS`,
  'internal/warnings/setWarningHandler': `${HANDLER_STATE}; a function argument (replay: function argument); ${NULL_AS_UNDEFINED} (undefined given, where null is the documented value)`,
  'io/errors/isBinaryFormatError': `${NOT_RECORDABLE}: instances of the error classes (BinaryFormatSyntaxError ...) are recorded as plain objects with their fields, which are not instances`,
  'io/readxl/excelSheets': `${NOT_RECORDABLE}: an ArrayBuffer is recorded without its bytes ({"$class":"ArrayBuffer"})`,
  'io/haven/readSav': `${NOT_RECORDABLE}: an ArrayBuffer is recorded without its bytes ({"$class":"ArrayBuffer"}), a DataView as an empty array`,
  'models/coxph/coxph': `${BOOL_TRUTHINESS}: control.timefix given as 1 and as null`,
  'models/glmer/glmer': `${NULL_AS_UNDEFINED}: options null; ${BAD_ARGS}: start that is not an object, family given as { family, link } where the type is a name`,
  'descriptive/pivot/pivotWider': `${BAD_ARGS}: namesVary given as a number`,
  'models/sandwich/vcovCL': `${BOOL_TRUTHINESS}: cadjust`,
  'models/coxphResiduals/coxphResiduals': `${BAD_ARGS}: a collapse vector with a null; ${BOOL_TRUTHINESS}: weighted`,
  'models/sandwich/scaledVcovOf': ARRAY_STATE,
  'models/coeftest/coeftest': `${ARRAY_STATE} (options.vcov)`,
  'htest/wilcoxTest/wilcoxTest': `${EVAL_ORDER}: \`Math.min(2 * pwilcox1(W, ...), 2 * pwilcox1(W - 1, ...), 1)\` (wilcoxTest.ts:917) with tables too large for both: the C++ reports the second's size`,
  'timeseries/arima/arima': NON_INDEX_KEY,
  // rStats.js 1.44.7 (PROGRESS.md V-1)
  'format/index/toBlocks': RECORD_LOSES,
  'io/delim/readCsv': `${NO_ENCODING}: GB18030 (1 call)`,
  'format/index/format': `${MAP_AS_VALUE}; ${RECORD_LOSES}`,
  'smoothing/loess/loess': `${BAD_ARGS}: a data frame with columns of strings where the type has columns of numbers (the JS ignores the columns the formula does not use)`,
  'numerics/interp/approx': `${BAD_ARGS}: method given as a number`,
  'descriptive/table/tabulate': `${NULL_AS_UNDEFINED}: { nbins: null }, read through a dynamic value inside the function`,
  'timeseries/structTS/structTS': REQUIRED_NAN,
  'htest/timeROC/survivalROC': REQUIRED_NAN,
  // rStats.js 1.47.0 (PROGRESS.md V-3)
  'models/survival/survfit': `${BOOL_TRUTHINESS}: robust given as 1; ${BAD_ARGS}: weights given as a string`,
  'htest/chisqTest/chisqTest': `${BAD_ARGS}: a NaN among the labels of a factor (Factor is (string | null | undefined)[])`,
  'htest/free1way/free1way': `a null or undefined in event (its type is boolean[]): the JS drops the row as missing, a C++ bool array holds false there, so the row counts as censored (another result, no error)`,
  'htest/trendTests/jonckheereTest': `${BAD_ARGS}: groups of booleans (GroupLabel is number | string)`,
  'format/warningCatalog/translatePatternForTest': `${NOT_RECORDABLE}: a RegExp in the patterns is recorded without its source ({"$class":"RegExp"})`,
};

let t = fs.readFileSync(file, 'utf8');
let n = 0;
t = t.replace(/^\| `([^`]+)` \|(.*)\| ([^|]*) \|$/gm, (line, id, mid, r) => {
  if (!reasons[id]) return line;
  n++;
  return `| \`${id}\` |${mid}| ${reasons[id].replace(/\|/g, '\\|')} |`;
});
fs.writeFileSync(file, t);
console.log(`reasons written: ${n}`);
