// A browser doesn't say how much memory there is. 7-Zip gets the most that it can use there.
#pragma once

struct sysinfo {
  unsigned long totalram;
  unsigned int mem_unit;
};

static inline int sysinfo(struct sysinfo *info) {
  info->totalram = 1ul << 31;
  info->mem_unit = 1;
  return 0;
}
