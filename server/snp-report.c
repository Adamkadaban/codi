/*
 * Prints a SEV-SNP attestation report as hexadecimal. The argument is the 64 bytes that the report should cover,
 * also as hexadecimal. The device is only open to root, so nothing else in the container can get a report.
 */
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>

#define REPORT_DATA_SIZE 64
#define REPORT_SIZE 1184
/* In front of the report: a status, its size and 24 reserved bytes (SEV-SNP Firmware ABI, table 25). */
#define HEADER_SIZE 32

struct report_request {
  uint8_t report_data[REPORT_DATA_SIZE];
  uint32_t vmpl;
  uint8_t reserved[28];
};

/* include/uapi/linux/sev-guest.h */
struct guest_request {
  uint8_t version;
  uint64_t request;
  uint64_t response;
  uint64_t firmware_error;
};
#define GET_REPORT _IOWR('S', 0, struct guest_request)

/* The driver in Azure's older guests, with Linux 5.15 */
struct old_guest_request {
  uint8_t request_type;
  uint8_t response_type;
  uint8_t version;
  uint16_t request_size;
  uint64_t request;
  uint16_t response_size;
  uint64_t response;
  uint32_t firmware_error;
};
#define OLD_GET_REPORT _IOWR('S', 1, struct old_guest_request)
#define OLD_RESPONSE_SIZE 1280

static int fail(const char *message) {
  perror(message);
  return 1;
}

int main(int argc, char **argv) {
  static struct report_request request;
  static uint8_t response[4000];

  if (argc != 2 || strlen(argv[1]) != REPORT_DATA_SIZE * 2) {
    fputs("Pass 64 bytes as hexadecimal\n", stderr);
    return 2;
  }
  for (int index = 0; index < REPORT_DATA_SIZE; index++) {
    if (sscanf(argv[1] + index * 2, "%2hhx", &request.report_data[index]) != 1) return 2;
  }

  int device = open("/dev/sev-guest", O_RDWR | O_CLOEXEC);
  if (device >= 0) {
    struct guest_request call = {
        .version = 1, .request = (uintptr_t)&request, .response = (uintptr_t)response};
    if (ioctl(device, GET_REPORT, &call) != 0) return fail("sev-guest");
  } else {
    device = open("/dev/sev", O_RDWR | O_CLOEXEC);
    if (device < 0) return fail("No SEV-SNP device");
    struct old_guest_request call = {.request_type = 5,
                                     .response_type = 6,
                                     .version = 1,
                                     .request_size = sizeof request,
                                     .request = (uintptr_t)&request,
                                     .response_size = OLD_RESPONSE_SIZE,
                                     .response = (uintptr_t)response};
    if (ioctl(device, OLD_GET_REPORT, &call) != 0) return fail("sev");
  }

  uint32_t status;
  memcpy(&status, response, sizeof status);
  if (status != 0) {
    fprintf(stderr, "The firmware refused with status %u\n", status);
    return 1;
  }
  for (int index = 0; index < REPORT_SIZE; index++) printf("%02x", response[HEADER_SIZE + index]);
  return 0;
}
