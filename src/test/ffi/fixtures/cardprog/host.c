#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdbool.h>
#include "wasm3.h"
typedef struct { bool used, dead; char id[32]; int sid; } prog_t;
extern void link_host(IM3Module m);
void lv_log_add(int level, const char * file, uint32_t line, const char * func, const char * fmt, ...)
{ va_list a; va_start(a, fmt); printf("  log%d: ", level); vprintf(fmt, a); printf("\n"); va_end(a); }
void hub_recv(int sid, const uint8_t * data, size_t size, bool binary)
{ printf("  hub_recv sid=%d size=%zu bin=%d: %.*s\n", sid, size, binary, (int)size, (const char *)data); }
uint64_t host_time_ms(void) { static uint64_t t = 1700000000123ULL; return t += 7; }
int main(int argc, char ** argv)
{
    FILE * f = fopen(argv[1], "rb"); fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    uint8_t * wasm = malloc(n); fread(wasm, 1, n, f); fclose(f);
    static prog_t prog = { true, false, "probe.prog", 7 };
    IM3Environment env = m3_NewEnvironment();
    IM3Runtime rt = m3_NewRuntime(env, 256 * 1024, &prog);
    IM3Module mod; M3Result r;
    if ((r = m3_ParseModule(env, &mod, wasm, n))) { printf("parse %s\n", r); return 1; }
    if ((r = m3_LoadModule(rt, mod))) { printf("load %s\n", r); return 1; }
    link_host(mod);
    const char * names[] = { "t_send_ok","t_send_oob","t_send_neg","t_write","t_write_oob","t_write_badiov","t_close","t_seek","t_read","t_fdstat","t_clock_lo","t_clock_hi","t_clock_oob","t_envsizes","t_environ","t_argsizes","t_args","t_random_a","t_random_b","t_random_oob","t_exit" };
    for (size_t i = 0; i < sizeof names / sizeof *names; i++) {
        IM3Function fn;
        if (m3_FindFunction(&fn, rt, names[i])) { printf("%s: not found\n", names[i]); continue; }
        r = m3_CallV(fn);
        int32_t out = 0; if (!r) m3_GetResultsV(fn, &out);
        size_t size; uint8_t * mem = m3_GetMemory(mod, &size, 0);
        uint64_t h = 1469598103934665603ULL; for (size_t k = 0; k < 1024; k++) { h ^= mem[k]; h *= 1099511628211ULL; }
        printf("%s: %s %d mem=%016llx\n", names[i], r ? r : "ok", out, (unsigned long long)h);
    }
    return 0;
}
