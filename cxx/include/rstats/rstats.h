/* rstats: the C interface (PROTOTYPE: not frozen, ABI version 0).
 *
 * One small set of functions for all of the library: build the arguments as values, call a function by its name, read
 * the outcome. C++ users include rstats/rstats.hpp, which wraps this with a typed function for each function of the
 * library; this header is for C and for the wrappers of other languages.
 *
 * Rules
 * - Every pointer to an rstats_value or rstats_outcome that a function RETURNS belongs to the caller, who releases it
 *   with rstats_value_free / rstats_outcome_free. (NULL may be given to both.)
 * - Arguments are borrowed: nothing here keeps a pointer of the caller's after it returned. Adding a value to a list or
 *   a dict copies the reference; the caller still frees its own.
 * - Strings are UTF-8. A returned `const char*` or `const double*` lives as long as the value it was read from.
 * - No C++ exception crosses this interface. A failed call gives an outcome with an error; a constructor or accessor
 *   returns NULL when memory ran out or the value has no such part.
 * - It may be used from several threads. The calls run one at a time, under a lock of the library.
 */
#ifndef RSTATS_H
#define RSTATS_H

#include <stddef.h>
#include <stdint.h>

#if defined(RSTATS_BUILD)
#if defined(_WIN32)
#define RSTATS_API __declspec(dllexport)
#else
#define RSTATS_API __attribute__((visibility("default")))
#endif
#elif defined(_WIN32)
#define RSTATS_API __declspec(dllimport)
#else
#define RSTATS_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define RSTATS_ABI_VERSION 0

/* The ABI version of the library that was loaded: the same as RSTATS_ABI_VERSION, or the header does not fit it */
RSTATS_API int32_t rstats_abi_version(void);
/* The version of rStats.js whose results the library gives, "1.50.0" */
RSTATS_API const char* rstats_version(void);

typedef struct rstats_value rstats_value;
typedef struct rstats_outcome rstats_outcome;

enum {
  RSTATS_NONE = 0,     /* no value: an argument left out, or a missing one */
  RSTATS_NUMBER = 1,
  RSTATS_BOOL = 2,
  RSTATS_STRING = 3,
  RSTATS_NUMBERS = 4,  /* an array of doubles; a missing value is NaN */
  RSTATS_LIST = 5,     /* of any values */
  RSTATS_DICT = 6,     /* names with values, in order: a data frame, the options of a call */
  RSTATS_RESULT = 7,   /* an object of the library (a fit, a test): its fields are read like those of a dict */
  RSTATS_BYTES = 8,
  RSTATS_FUNCTION = 9,
  RSTATS_OTHER = 10
};

/* ---- making values ---- */

RSTATS_API rstats_value* rstats_none(void);
/* R's NULL, for the few arguments that take it for a value of its own; elsewhere the same as rstats_none. A missing
 * number is NaN. */
RSTATS_API rstats_value* rstats_null(void);
RSTATS_API rstats_value* rstats_number(double x);
RSTATS_API rstats_value* rstats_bool(int32_t x);
RSTATS_API rstats_value* rstats_string(const char* utf8, size_t length);
RSTATS_API rstats_value* rstats_bytes(const void* data, size_t length);
RSTATS_API rstats_value* rstats_numbers(const double* x, size_t count); /* (copied) */
RSTATS_API rstats_value* rstats_list(void);
RSTATS_API rstats_value* rstats_dict(void);
/* 1 when it was added, 0 when `list` is no list / `dict` no dict */
RSTATS_API int32_t rstats_list_add(rstats_value* list, const rstats_value* x);
RSTATS_API int32_t rstats_dict_set(rstats_value* dict, const char* key, size_t key_length, const rstats_value* x);

/* A function of the caller's that the library calls (optim's fn). It returns a new value, which the library frees, or
 * NULL / rstats_failure(...) to end the call with an error. `release` (may be NULL) is called with `user` when the
 * library no longer needs it. */
typedef rstats_value* (*rstats_callback)(void* user, const rstats_value* const* args, size_t count);
RSTATS_API rstats_value* rstats_function(rstats_callback f, void* user, void (*release)(void* user));
RSTATS_API rstats_value* rstats_failure(const char* message);

RSTATS_API rstats_value* rstats_value_copy(const rstats_value* x); /* (another reference to the same contents) */
RSTATS_API void rstats_value_free(rstats_value* x);

/* ---- reading values ---- */

RSTATS_API int32_t rstats_kind(const rstats_value* x);
/* 1 and the value in *out, or 0 when x is of another kind. (a missing number is NaN) */
RSTATS_API int32_t rstats_get_number(const rstats_value* x, double* out);
RSTATS_API int32_t rstats_get_bool(const rstats_value* x, int32_t* out);
/* The text or the bytes, with a NUL after them; NULL when x is of another kind */
RSTATS_API const char* rstats_get_string(const rstats_value* x, size_t* length);
RSTATS_API const double* rstats_get_numbers(const rstats_value* x, size_t* count);
/* The number of elements (numbers, list) or of fields (dict, result) */
RSTATS_API size_t rstats_size(const rstats_value* x);
/* The element or the field at `index`, from 0 */
RSTATS_API rstats_value* rstats_at(const rstats_value* x, size_t index);
/* The name of the field at `index`: of a result in the form p_value, of a dict as it is */
RSTATS_API const char* rstats_key(const rstats_value* x, size_t index, size_t* length);
/* The field of that name (p_value or pValue), or NULL when there is none */
RSTATS_API rstats_value* rstats_field(const rstats_value* x, const char* name);
/* The type of a result, "TTestResult"; NULL for the other kinds */
RSTATS_API const char* rstats_type_name(const rstats_value* x);

/* ---- calls ---- */

/* Calls the function of that name (t_test or tTest). Its options are a dict, in the place after its other arguments;
 * a NULL among the arguments is one that is left out. */
RSTATS_API rstats_outcome* rstats_call(const char* name, const rstats_value* const* args, size_t count);
/* Calls a value of the kind RSTATS_FUNCTION, such as the one that ecdf returns */
RSTATS_API rstats_outcome* rstats_call_value(const rstats_value* f, const rstats_value* const* args, size_t count);

/* NULL when the call succeeded, otherwise the message */
RSTATS_API const char* rstats_error(const rstats_outcome* o);
/* The kind of the error: "TypeError", "RangeError", "Error"; NULL when the call succeeded */
RSTATS_API const char* rstats_error_type(const rstats_outcome* o);
/* What the call returned (a new reference); NULL when it failed */
RSTATS_API rstats_value* rstats_result(const rstats_outcome* o);
/* The warnings, in order: the message, and the function that gave it */
RSTATS_API size_t rstats_warning_count(const rstats_outcome* o);
RSTATS_API const char* rstats_warning(const rstats_outcome* o, size_t index);
RSTATS_API const char* rstats_warning_source(const rstats_outcome* o, size_t index);
RSTATS_API void rstats_outcome_free(rstats_outcome* o);

/* The names of the functions, in alphabetical order; NULL past the end */
RSTATS_API size_t rstats_function_count(void);
RSTATS_API const char* rstats_function_name(size_t index);

#ifdef __cplusplus
}
#endif

#endif
