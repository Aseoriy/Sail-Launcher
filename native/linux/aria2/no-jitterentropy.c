/* Ubuntu's static OpenSSL refers to libjitterentropy, an optional extra source of randomness that is only used when a
 * program asks for "JITTER". aria2 does not: OpenSSL takes its randomness from the kernel. These say "not available",
 * so anything that did ask would get an error and never weak numbers. */
#include <stddef.h>
#include <sys/types.h>
struct rand_data;
unsigned int jent_version(void) { return 0; }
int jent_entropy_init_ex(unsigned int osr, unsigned int flags) { (void)osr; (void)flags; return 1; }
struct rand_data *jent_entropy_collector_alloc(unsigned int osr, unsigned int flags) { (void)osr; (void)flags; return NULL; }
void jent_entropy_collector_free(struct rand_data *collector) { (void)collector; }
ssize_t jent_read_entropy(struct rand_data *collector, char *data, size_t length) { (void)collector; (void)data; (void)length; return -1; }
