/* Tenký obal nad CArgon2 pre WebAssembly (Steganosaurus web, krok 09).
   Zdroj pravdy je ../SteganosaurusCore/Sources/CArgon2 (bez úprav); tu je iba volanie argon2_ctx
   s pevnou verziou 0x13, Argon2id, threads = 1 (lanes = p sa počítajú postupne, výsledok je rovnaký
   ako pri p vláknach).

   Pamäť blokov Argon2 (allocate_cbk): priamo memory.grow, nie malloc. malloc z wasi-libc (dlmalloc nad
   sbrk(intptr_t)) nevie na wasm32 vydať 2 GiB naraz (overené: 1984 MiB áno, 2048 MiB NULL). Nové stránky
   sú vždy za doterajším koncom pamäte, dlmalloc ich nepoužíva (sbrk zisťuje koniec z memory.size).
   free_cbk nič nevracia (pamäť WASM sa nedá zmenšiť): CArgon2 bloky pred uvoľnením sám vynuluje
   a JS používa pre každý výpočet novú inštanciu, ktorej pamäť po výpočte vynuluje a zahodí. */
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include "argon2.h"

#define SG_EXPORT(name) __attribute__((export_name(name), visibility("default")))

#define SG_WASM_PAGE 65536u

static int sg_alloc_blocks(uint8_t **memory, size_t bytes) {
    *memory = NULL;
    if (bytes == 0) return ARGON2_MEMORY_ALLOCATION_ERROR;
    size_t pages = bytes / SG_WASM_PAGE + (bytes % SG_WASM_PAGE != 0);
    size_t old = __builtin_wasm_memory_grow(0, pages);
    if (old == (size_t)-1) return ARGON2_MEMORY_ALLOCATION_ERROR; /* prehliadač nedal pamäť */
    *memory = (uint8_t *)(old * SG_WASM_PAGE);
    return ARGON2_OK;
}

static void sg_free_blocks(uint8_t *memory, size_t bytes) {
    (void)memory; (void)bytes; /* pamäť WASM sa nevracia; zahodí sa s inštanciou */
}

SG_EXPORT("sg_argon2id")
int sg_argon2id(uint8_t *out, uint32_t outlen,
                uint8_t *pwd, uint32_t pwdlen,
                uint8_t *salt, uint32_t saltlen,
                uint8_t *secret, uint32_t secretlen,
                uint8_t *ad, uint32_t adlen,
                uint32_t t_cost, uint32_t m_cost, uint32_t lanes) {
    argon2_context ctx = {
        .out = out, .outlen = outlen,
        .pwd = pwd, .pwdlen = pwdlen,
        .salt = salt, .saltlen = saltlen,
        .secret = secretlen ? secret : NULL, .secretlen = secretlen,
        .ad = adlen ? ad : NULL, .adlen = adlen,
        .t_cost = t_cost, .m_cost = m_cost,
        .lanes = lanes, .threads = 1,
        .version = ARGON2_VERSION_13,
        .allocate_cbk = sg_alloc_blocks, .free_cbk = sg_free_blocks,
        .flags = ARGON2_DEFAULT_FLAGS,
    };
    return argon2_ctx(&ctx, Argon2_id);
}

SG_EXPORT("sg_malloc")
void *sg_malloc(uint32_t size) { return malloc(size); }

SG_EXPORT("sg_free")
void sg_free(void *ptr) { free(ptr); }
