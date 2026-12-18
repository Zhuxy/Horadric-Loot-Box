#import <Foundation/Foundation.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <unistd.h>
#ifndef HLB_PICKER_NO_UI
#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#endif

typedef void (*HLBSyncCallback)(void *context, const char *result);

static BOOL HLBIsSymlinkAtURL(NSURL *url) {
  const char *p = url.path.fileSystemRepresentation;
  if (!p) return NO;
  struct stat st;
  return lstat(p, &st) == 0 && S_ISLNK(st.st_mode);
}

static BOOL HLBEntryExistsAtURL(NSURL *url) {
  const char *p = url.path.fileSystemRepresentation;
  if (!p) return NO;
  struct stat st;
  return lstat(p, &st) == 0;
}

static BOOL HLBIsExcludedDirName(NSString *name) {
  if (name.length == 0 || [name hasPrefix:@"."]) return YES;
  return [name.lowercaseString isEqualToString:@"horadriclootbox-vaults"];
}

static BOOL HLBIsVaultOrTempFileName(NSString *name) {
  NSString *lower = name.lowercaseString;
  return [lower hasSuffix:@".hlb.json"] ||
         [lower hasSuffix:@".hvault.json"] ||
         [lower hasSuffix:@".hlb.json.bak"] ||
         [lower hasSuffix:@".hvault.json.bak"] ||
         [lower hasSuffix:@".hlb-tmp"];
}

/// Entries a save folder never contributes or exports: hidden entries, Horadric Vault files/dirs
/// (`HoradricLootBox-Vaults`, `.hlb.json`, `.hvault.json`, `.json.bak`), and `.hlb-tmp` temp files.
/// Character folders named `Exports` are NOT excluded (`Documents/exports` is guarded by path).
static BOOL HLBSkipName(NSString *name) {
  return HLBIsExcludedDirName(name) || HLBIsVaultOrTempFileName(name);
}

static BOOL HLBIsSaveName(NSString *name) {
  NSString *ext = name.pathExtension.lowercaseString;
  return [ext isEqualToString:@"d2s"] || [ext isEqualToString:@"d2i"];
}

static BOOL HLBIsManagedSaveFileName(NSString *name) {
  NSString *ext = name.pathExtension.lowercaseString;
  return [ext isEqualToString:@"d2s"] || [ext isEqualToString:@"d2i"] || [ext isEqualToString:@"swpage"];
}

static BOOL HLBIsSaveDirName(NSString *name) {
  return [name.lowercaseString isEqualToString:@"save"];
}

static uint16_t HLBReadLE16(const uint8_t *b, NSUInteger off) {
  return (uint16_t)b[off] | ((uint16_t)b[off + 1] << 8);
}

static uint32_t HLBReadLE32(const uint8_t *b, NSUInteger off) {
  return (uint32_t)b[off] | ((uint32_t)b[off + 1] << 8) | ((uint32_t)b[off + 2] << 16) | ((uint32_t)b[off + 3] << 24);
}

static const NSUInteger HLBMaxSaveFileBytes = 16u * 1024u * 1024u;

/// Validates minimum D2R .d2s structure matching src/core/d2s.ts:
/// magic (0xAA55AA55), version (97..105), exact header file size and checksum, stats terminator and skills/items headers,
/// quests marker 'Woo!' at 16 + charSize, and stats marker 'gf' at 16 + charSize + 430.
static BOOL HLBIsValidD2SData(NSData *data) {
  NSUInteger len = data.length;
  if (len < 16 || len > HLBMaxSaveFileBytes) return NO;
  const uint8_t *b = (const uint8_t *)data.bytes;
  if (HLBReadLE32(b, 0) != 0xAA55AA55u) return NO;
  uint32_t version = HLBReadLE32(b, 4);
  if (version < 97 || version > 105) return NO;
  NSUInteger charSize = (version >= 104) ? 387 : 319;
  NSUInteger questOff = 16 + charSize;
  NSUInteger gfOff = questOff + 298 + 80 + 52;
  if (len < gfOff + 2) return NO;
  uint32_t declaredSize = HLBReadLE32(b, 8);
  if (declaredSize != len) return NO;
  if (b[questOff] != 'W' || b[questOff + 1] != 'o' || b[questOff + 2] != 'o' || b[questOff + 3] != '!') return NO;
  if (HLBReadLE16(b, gfOff) != 0x6667u) return NO;
  // Character-save stats (ItemStatCost CSvBits, IDs 0..15), followed by the
  // 9-bit terminator, byte-aligned skills and item-list headers. Never search
  // for marker bytes: those can also occur inside truncated stat values.
  static const uint8_t widths[] = {10,10,10,10,10,8,21,21,21,21,21,21,7,32,25,25};
  NSUInteger bit = (gfOff + 2) * 8;
  for (;;) {
    if (bit + 9 > len * 8) return NO;
    unsigned id = 0;
    for (unsigned i = 0; i < 9; i++, bit++) id |= ((b[bit / 8] >> (bit % 8)) & 1u) << i;
    if (id == 511) break;
    if (id >= sizeof(widths) || bit + widths[id] > len * 8) return NO;
    bit += widths[id];
  }
  NSUInteger skills = (bit + 7) / 8;
  NSUInteger flagsOff = 16 + (version >= 104 ? 4 : 20);
  NSUInteger items = skills + 2 + b[flagsOff + 6];
  if (items + 4 > len || HLBReadLE16(b, skills) != 0x6669u || HLBReadLE16(b, items) != 0x4D4Au) return NO;
  // A length field alone cannot establish completeness after truncation. The
  // game checksum covers the entire file, including item bodies and tail.
  uint32_t checksum = 0;
  for (NSUInteger i = 0; i < len; i++) {
    checksum = ((checksum << 1) | (checksum >> 31)) + ((i >= 12 && i < 16) ? 0 : b[i]);
  }
  return checksum == HLBReadLE32(b, 12);
}

/// Validates D2R .d2i shared-stash structure matching src/core/d2i.ts:
/// at least one 64-byte tab header with magic 0xAA55AA55, format < 16, version 97..105,
/// valid tab byte size within file bounds, and 'JM' items header on non-Chronicle tabs.
static BOOL HLBIsValidD2IData(NSData *data) {
  NSUInteger len = data.length;
  if (len < 64 || len > HLBMaxSaveFileBytes) return NO;
  const uint8_t *b = (const uint8_t *)data.bytes;
  NSUInteger off = 0;
  NSInteger tabs = 0;
  while (len - off >= 64 && HLBReadLE32(b, off) == 0xAA55AA55u) {
    uint32_t stashFormat = HLBReadLE32(b, off + 4);
    uint32_t version = HLBReadLE32(b, off + 8);
    uint16_t tabSize = HLBReadLE16(b, off + 16);
    if (stashFormat >= 16 || version < 97 || version > 105) return NO;
    if (tabSize < 64 || off + tabSize > len) return NO;
    uint8_t tabType = (stashFormat < 2) ? 0 : b[off + 20];
    if (tabType != 2) {
      if (tabSize < 68 || HLBReadLE16(b, off + 64) != 0x4D4Au) return NO;
    }
    off += tabSize;
    tabs++;
  }
  return tabs > 0 && off == len; // No partial next header or unverified trailing bytes.
}

/// Validates .swpage sidecar structure matching src/core/swpage.ts.
static BOOL HLBIsValidSwpageData(NSData *data) {
  NSUInteger len = data.length;
  if (len < 8 + 5 * 2 || len > HLBMaxSaveFileBytes) return NO;
  const uint8_t *b = (const uint8_t *)data.bytes;
  if (b[0] != 'S' || b[1] != 'W' || b[2] != 'P' || b[3] != 'G') return NO;
  uint8_t version = b[4];
  if (version != 1 && version != 2) return NO;
  if (b[5] >= 5) return NO;
  // Pending page turns are read-only in the app. Do not copy an unsettled
  // journal (including one whose required journal was lost) into another save.
  // Let D2R Mobile settle it before importing/exporting the whole group.
  if (version == 2 && b[6] != 0) return NO;
  NSUInteger pos = 8;
  for (NSInteger pg = 0; pg < 5; pg++) {
    if (pos + 2 > len) return NO;
    uint16_t count = HLBReadLE16(b, pos);
    pos += 2;
    for (uint16_t i = 0; i < count; i++) {
      if (pos + 4 > len) return NO;
      uint16_t itemLen = HLBReadLE16(b, pos + 2);
      pos += 4;
      if (itemLen == 0 || pos + itemLen > len) return NO;
      pos += itemLen;
    }
  }
  return pos == len;
}

static BOOL HLBIsValidManagedSaveData(NSString *name, NSData *data) {
  NSString *ext = name.pathExtension.lowercaseString;
  if ([ext isEqualToString:@"d2s"]) return HLBIsValidD2SData(data);
  if ([ext isEqualToString:@"d2i"]) return HLBIsValidD2IData(data);
  if ([ext isEqualToString:@"swpage"]) return HLBIsValidSwpageData(data);
  return YES;
}

static BOOL HLBIsValidSaveFile(NSURL *file) {
  NSNumber *fileSize = nil;
  if (![file getResourceValue:&fileSize forKey:NSURLFileSizeKey error:nil]) return NO;
  NSUInteger sz = fileSize.unsignedIntegerValue;
  NSString *ext = file.pathExtension.lowercaseString;
  NSUInteger minSize = [ext isEqualToString:@"d2s"] ? 767 : ([ext isEqualToString:@"d2i"] ? 64 : 0);
  if (!minSize || sz < minSize || sz > HLBMaxSaveFileBytes) return NO;
  NSData *data = [NSData dataWithContentsOfURL:file options:NSDataReadingMappedIfSafe error:nil];
  if (!data) return NO;
  if ([ext isEqualToString:@"d2s"]) return HLBIsValidD2SData(data);
  if ([ext isEqualToString:@"d2i"]) return HLBIsValidD2IData(data);
  return NO;
}

static NSInteger HLBSaveCount(NSURL *folder) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *entries = [fm contentsOfDirectoryAtURL:folder
                                includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                                   options:NSDirectoryEnumerationSkipsHiddenFiles
                                                     error:nil];
  NSInteger count = 0;
  for (NSURL *entry in entries) {
    if (HLBSkipName(entry.lastPathComponent)) continue;
    if (HLBIsSymlinkAtURL(entry)) continue;
    NSNumber *isSymlink = nil;
    [entry getResourceValue:&isSymlink forKey:NSURLIsSymbolicLinkKey error:nil];
    if (isSymlink.boolValue) continue;
    NSNumber *isDirectory = nil;
    [entry getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:nil];
    if (isDirectory.boolValue) {
      for (NSURL *child in [fm contentsOfDirectoryAtURL:entry
                                   includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                                      options:NSDirectoryEnumerationSkipsHiddenFiles
                                                        error:nil]) {
        if (HLBSkipName(child.lastPathComponent)) continue;
        if (HLBIsSymlinkAtURL(child)) continue;
        NSNumber *childSym = nil;
        [child getResourceValue:&childSym forKey:NSURLIsSymbolicLinkKey error:nil];
        if (childSym.boolValue) continue;
        NSNumber *childDir = nil;
        [child getResourceValue:&childDir forKey:NSURLIsDirectoryKey error:nil];
        if (!childDir.boolValue && HLBIsSaveName(child.lastPathComponent) && HLBIsValidSaveFile(child)) count++;
      }
    } else if (HLBIsSaveName(entry.lastPathComponent) && HLBIsValidSaveFile(entry)) {
      count++;
    }
  }
  return count;
}

/// A wrong pick (iCloud Drive, the Files root, a photo library) can hold tens of thousands of
/// entries; reject such a folder instead of scanning or copying it.
static const NSUInteger HLBMaxImportEntries = 4000;
/// How many save files the structural header check opens before giving up.
static const NSInteger HLBMaxMagicProbes = 64;

typedef NS_ENUM(NSInteger, HLBScanResult) {
  HLBScanOK = 0,
  HLBScanNoSaves,
  HLBScanNotAD2Save,
  HLBScanTooBig,
  HLBScanUnreadable,
  HLBScanNotNamedSave,
  HLBScanUpperDirWithSave,
  HLBScanNotDirectory,
};

static BOOL HLBHasDirectSaveSubdir(NSURL *folder) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *top = [fm contentsOfDirectoryAtURL:folder
                            includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                               options:NSDirectoryEnumerationSkipsHiddenFiles
                                                 error:nil];
  for (NSURL *entry in top) {
    NSString *name = entry.lastPathComponent;
    if (HLBSkipName(name) || HLBIsSymlinkAtURL(entry)) continue;
    NSNumber *isDir = nil;
    if ([entry getResourceValue:&isDir forKey:NSURLIsDirectoryKey error:nil] && isDir.boolValue && HLBIsSaveDirName(name)) {
      return YES;
    }
  }
  return NO;
}

/// Validates a picked folder as a D2R Mobile `save` folder itself (not its parent directory,
/// not a wrapper containing a `save` child directory even in mixed layouts, and not a single
/// character subfolder) without reading anything large: it verifies the folder name is `save`,
/// walks the depth the app reads (the folder plus one level of per-character subfolders), counts
/// `.d2s`/`.d2i` files, and requires at least one of them to carry the Diablo II signature.
/// Every loop is capped, so a wrong pick fails in milliseconds instead of freezing on a huge tree.
static HLBScanResult HLBScanSaveFolder(NSURL *folder, NSInteger *saves) {
  *saves = 0;
  if (HLBIsSymlinkAtURL(folder)) return HLBScanNotDirectory;
  NSFileManager *fm = NSFileManager.defaultManager;
  BOOL isDir = NO;
  if (![fm fileExistsAtPath:folder.path isDirectory:&isDir]) return HLBScanUnreadable;
  if (!isDir) return HLBScanNotDirectory;

  NSError *topError = nil;
  NSArray<NSURL *> *top = [fm contentsOfDirectoryAtURL:folder
                            includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                               options:NSDirectoryEnumerationSkipsHiddenFiles
                                                 error:&topError];
  if (!top || topError) return HLBScanUnreadable;

  BOOL isNamedSave = HLBIsSaveDirName(folder.lastPathComponent);
  NSUInteger entries = 0;
  NSMutableArray<NSURL *> *found = [NSMutableArray array];

  for (NSURL *entry in top) {
    NSString *name = entry.lastPathComponent;
    if (HLBSkipName(name)) continue;
    if (++entries > HLBMaxImportEntries) return HLBScanTooBig;

    if (HLBIsSymlinkAtURL(entry)) continue;
    NSNumber *isSymlink = nil;
    [entry getResourceValue:&isSymlink forKey:NSURLIsSymbolicLinkKey error:nil];
    if (isSymlink.boolValue) continue;

    NSNumber *isDirectory = nil;
    if (![entry getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:nil]) continue;
    if (isDirectory.boolValue && HLBIsSaveDirName(name)) {
      // Any direct `save` subdirectory marks this folder as an upper/wrapper directory, even if
      // mixed with character folders or flat saves at this level.
      return HLBScanUpperDirWithSave;
    }

    if (!isNamedSave) continue;

    if (!isDirectory.boolValue) {
      if (HLBIsSaveName(name)) [found addObject:entry];
      continue;
    }

    // One level of character subfolders (D2R Mobile gives each character its own folder).
    NSArray<NSURL *> *inside = [fm contentsOfDirectoryAtURL:entry
                                 includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                                    options:NSDirectoryEnumerationSkipsHiddenFiles
                                                      error:nil];
    for (NSURL *child in inside) {
      NSString *childName = child.lastPathComponent;
      if (HLBSkipName(childName)) continue;
      if (++entries > HLBMaxImportEntries) return HLBScanTooBig;
      if (!HLBIsSaveName(childName)) continue;
      if (HLBIsSymlinkAtURL(child)) continue;
      NSNumber *childSym = nil;
      [child getResourceValue:&childSym forKey:NSURLIsSymbolicLinkKey error:nil];
      if (childSym.boolValue) continue;
      NSNumber *childIsDirectory = nil;
      [child getResourceValue:&childIsDirectory forKey:NSURLIsDirectoryKey error:nil];
      if (!childIsDirectory.boolValue) [found addObject:child];
    }
  }

  if (!isNamedSave) {
    return HLBScanNotNamedSave;
  }

  *saves = (NSInteger)found.count;
  if (!found.count) return HLBScanNoSaves;
  for (NSUInteger i = 0; i < found.count && i < (NSUInteger)HLBMaxMagicProbes; i++) {
    if (!HLBIsValidSaveFile(found[i])) return HLBScanNotAD2Save;
  }
  return HLBScanOK;
}

/// Absolute path used to compare two folders (symlinks resolved, `.`/`..` folded).
static NSString *HLBComparablePath(NSURL *url) {
  return url.URLByResolvingSymlinksInPath.standardizedURL.path;
}

static BOOL HLBPathIsSameOrInside(NSString *candidate, NSString *container) {
  if (!candidate.length || !container.length) return NO;
  if ([candidate isEqualToString:container]) return YES;
  NSString *prefix = [container hasSuffix:@"/"] ? container : [container stringByAppendingString:@"/"];
  return [candidate hasPrefix:prefix];
}

static BOOL HLBIsAppOwnedFolder(NSURL *selected, NSURL *workspace) {
  NSString *cand = HLBComparablePath(selected);
  if (HLBPathIsSameOrInside(cand, HLBComparablePath(workspace))) return YES;
  NSURL *docs = [workspace URLByDeletingLastPathComponent];
  for (NSString *appDir in @[ @"HoradricLootBox-Vaults", @"HLB Backups", @"HLB Export Recovery", @"exports", @"resources" ]) {
    if (HLBPathIsSameOrInside(cand, HLBComparablePath([docs URLByAppendingPathComponent:appDir isDirectory:YES]))) {
      return YES;
    }
  }
  return NO;
}

/// Copies a save tree from `srcDir` into `stagedDir` (for import) while excluding vaults,
/// hidden entries, temp files, and symlinks.
static BOOL HLBCopyFilteredSaveTree(NSURL *srcDir, NSURL *dstDir, NSInteger *copiedSaves, NSError **error) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *entries = [fm contentsOfDirectoryAtURL:srcDir
                                includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                                   options:0
                                                     error:error];
  if (!entries) return NO;

  BOOL ensuredDst = NO;
  for (NSURL *entry in entries) {
    NSString *name = entry.lastPathComponent;
    if (HLBSkipName(name)) continue;
    if (HLBIsSymlinkAtURL(entry)) continue;

    NSNumber *isSymlink = nil;
    [entry getResourceValue:&isSymlink forKey:NSURLIsSymbolicLinkKey error:nil];
    if (isSymlink.boolValue) continue;

    NSNumber *isDirectory = nil;
    if (![entry getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:error]) return NO;

    if (isDirectory.boolValue) {
      NSURL *subDst = [dstDir URLByAppendingPathComponent:name isDirectory:YES];
      if (!HLBCopyFilteredSaveTree(entry, subDst, copiedSaves, error)) return NO;
      continue;
    }

    if (!ensuredDst) {
      if (![fm createDirectoryAtURL:dstDir withIntermediateDirectories:YES attributes:nil error:error]) return NO;
      ensuredDst = YES;
    }
    if (HLBIsManagedSaveFileName(name)) {
      NSData *checkData = [NSData dataWithContentsOfURL:entry options:NSDataReadingMappedIfSafe error:error];
      if (!checkData) return NO;
      if (!HLBIsValidManagedSaveData(name, checkData)) {
        if (error) {
          *error = [NSError errorWithDomain:@"HLBSaveSync"
                                       code:1001
                                   userInfo:@{ NSLocalizedDescriptionKey: [NSString stringWithFormat:@"存档文件 %@ 头部或结构不完整，已取消操作。", name] }];
        }
        return NO;
      }
    }
    NSURL *dstFile = [dstDir URLByAppendingPathComponent:name isDirectory:NO];
    if (![fm copyItemAtURL:entry toURL:dstFile error:error]) return NO;
    if (copiedSaves && HLBIsSaveName(name)) (*copiedSaves)++;
  }
  return YES;
}

/// Snapshots existing target files before export touches anything, so even if both an export
/// write and its in-place rollback fail, a full set of original target saves stays on disk.
static BOOL HLBSnapshotTargetTree(NSURL *srcDir, NSURL *dstDir, NSError **error) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *entries = [fm contentsOfDirectoryAtURL:srcDir
                                includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                                   options:0
                                                     error:error];
  if (!entries) return NO;
  BOOL ensuredDst = NO;
  for (NSURL *entry in entries) {
    NSString *name = entry.lastPathComponent;
    if (HLBSkipName(name) || HLBIsSymlinkAtURL(entry)) continue;
    NSNumber *isSymlink = nil;
    [entry getResourceValue:&isSymlink forKey:NSURLIsSymbolicLinkKey error:nil];
    if (isSymlink.boolValue) continue;
    NSNumber *isDirectory = nil;
    if (![entry getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:error]) return NO;
    if (isDirectory.boolValue) {
      if (!HLBSnapshotTargetTree(entry, [dstDir URLByAppendingPathComponent:name isDirectory:YES], error)) return NO;
      continue;
    }
    if (!ensuredDst) {
      if (![fm createDirectoryAtURL:dstDir withIntermediateDirectories:YES attributes:nil error:error]) return NO;
      ensuredDst = YES;
    }
    if (![fm copyItemAtURL:entry toURL:[dstDir URLByAppendingPathComponent:name isDirectory:NO] error:error]) return NO;
  }
  return YES;
}

@interface HLBExportPlanItem : NSObject
@property(nonatomic, copy) NSArray<NSString *> *components;
@property(nonatomic, strong) NSData *data;
@property(nonatomic, assign) BOOL isSaveCounted;
@end

@implementation HLBExportPlanItem
@end

@interface HLBExportUndoEntry : NSObject
@property(nonatomic, strong) NSURL *dstFile;
@property(nonatomic, assign) BOOL existed;
@property(nonatomic, strong) NSData *oldData;
@end

@implementation HLBExportUndoEntry
@end

#ifdef HLB_PICKER_NO_UI
typedef BOOL (*HLBTestWriteHook)(NSURL *dstFile, BOOL isRollback, NSError **error);
static HLBTestWriteHook hlb_test_write_hook = NULL;
#endif

static BOOL HLBCollectExportPlan(NSURL *srcDir, NSArray<NSString *> *prefix, NSMutableArray<HLBExportPlanItem *> *plan, NSError **error) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *raw = [fm contentsOfDirectoryAtURL:srcDir
                            includingPropertiesForKeys:@[ NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey ]
                                               options:0
                                                 error:error];
  if (!raw) return NO;
  NSArray<NSURL *> *entries = [raw sortedArrayUsingComparator:^NSComparisonResult(NSURL *a, NSURL *b) {
    return [a.lastPathComponent compare:b.lastPathComponent options:NSCaseInsensitiveSearch | NSLiteralSearch];
  }];

  for (NSURL *entry in entries) {
    NSString *name = entry.lastPathComponent;
    if (HLBSkipName(name)) continue;
    if (HLBIsSymlinkAtURL(entry)) {
      if (error) *error = [NSError errorWithDomain:@"HLBSaveSync" code:1003
        userInfo:@{NSLocalizedDescriptionKey: @"工作区包含符号链接，无法完整导出。"}];
      return NO;
    }

    NSNumber *isSymlink = nil;
    [entry getResourceValue:&isSymlink forKey:NSURLIsSymbolicLinkKey error:nil];
    if (isSymlink.boolValue) continue;

    NSNumber *isDirectory = nil;
    if (![entry getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:error]) return NO;

    NSArray<NSString *> *nextComponents = [prefix arrayByAddingObject:name];
    if (isDirectory.boolValue) {
      // Never re-export a nested `save` directory if an old workspace carried one.
      if (prefix.count == 0 && HLBIsSaveDirName(name)) continue;
      if (!HLBCollectExportPlan(entry, nextComponents, plan, error)) return NO;
      continue;
    }

    NSData *data = [NSData dataWithContentsOfURL:entry options:0 error:error];
    if (!data) return NO;
    if (HLBIsManagedSaveFileName(name) && !HLBIsValidManagedSaveData(name, data)) {
      if (error) {
        *error = [NSError errorWithDomain:@"HLBSaveSync"
                                     code:1002
                                 userInfo:@{ NSLocalizedDescriptionKey: [NSString stringWithFormat:@"工作区中的存档文件 %@ 头部无效或已被截断，已取消导出以防覆盖目标存档。", name] }];
      }
      return NO;
    }
    HLBExportPlanItem *item = [HLBExportPlanItem new];
    item.components = nextComponents;
    item.data = data;
    item.isSaveCounted = HLBIsSaveName(name);
    [plan addObject:item];
  }
  return YES;
}

static NSString *HLBImportScanErrorMessage(HLBScanResult scan) {
  switch (scan) {
    case HLBScanOK:
      return nil;
    case HLBScanUpperDirWithSave:
      return @"所选目录是包含 save 子文件夹的上层目录，请点进并选择其中的 save 文件夹本身。";
    case HLBScanNotNamedSave:
      return @"请选择 D2R Mobile 的 save 文件夹本身（当前选中的目录名不是 save），请重新选择。";
    case HLBScanNoSaves:
      return @"所选 save 文件夹中没有 .d2s 或 .d2i 存档，请确认选择了正确的 D2R Mobile save 目录后重新选择。";
    case HLBScanNotAD2Save:
      return @"所选 save 文件夹里的 .d2s / .d2i 文件不是有效的 D2R 存档（文件头不匹配），已取消导入。";
    case HLBScanTooBig:
      return [NSString stringWithFormat:@"所选文件夹里有超过 %lu 个文件或子文件夹，看起来不是 save 文件夹，已取消导入。", (unsigned long)HLBMaxImportEntries];
    case HLBScanUnreadable:
    case HLBScanNotDirectory:
      return @"无法读取所选文件夹，请重新选择。";
  }
  return @"所选文件夹无效，请重新选择。";
}

static NSString *HLBExportScanErrorMessage(HLBScanResult scan) {
  switch (scan) {
    case HLBScanOK:
      return nil;
    case HLBScanUpperDirWithSave:
      return @"所选目录是包含 save 子文件夹的上层目录，已取消导出（不会在里面新建嵌套 save 目录）；请打开并选择里面的 save 文件夹本身。";
    case HLBScanNotNamedSave:
      return @"导出目标必须是 D2R Mobile 的 save 文件夹本身（当前选中的目录名不是 save），已取消导出，请重新选择。";
    case HLBScanNoSaves:
      return @"无法验证所选 save 文件夹为有效的 D2R Mobile 存档目录（缺少 .d2s 或 .d2i 存档），已取消导出，请重新选择。";
    case HLBScanNotAD2Save:
      return @"所选 save 文件夹里的 .d2s / .d2i 文件头无效，已取消导出以防误覆盖，请重新选择。";
    case HLBScanTooBig:
      return [NSString stringWithFormat:@"所选文件夹内容过多（超过 %lu 项），看起来不是 D2R Mobile 的 save 文件夹，已取消导出。", (unsigned long)HLBMaxImportEntries];
    case HLBScanUnreadable:
    case HLBScanNotDirectory:
      return @"无法读取或验证所选目标目录，已取消导出，请重新选择。";
  }
  return @"导出目标验证失败，已取消导出，请重新选择。";
}

// 只检查来源目录内的关联，整组复制无需目标已有同一份侧文件。
static NSString *HLBCheckChroniclePair(NSURL *root) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSURL *> *entries = [fm contentsOfDirectoryAtURL:root includingPropertiesForKeys:nil options:0 error:nil];
  if (!entries) return @"无法核实编年史侧文件访问权限。";
  for (NSURL *entry in entries) {
    if (![entry.pathExtension.lowercaseString isEqualToString:@"swvault"]) continue;
    NSString *base = entry.lastPathComponent.stringByDeletingPathExtension;
    NSArray *names = @[@"ModernSharedStashSoftCoreV2", @"ModernSharedStashHardCoreV2",
                       @"SharedStashSoftCoreV2", @"SharedStashHardCoreV2"];
    NSString *file = [base stringByAppendingPathExtension:@"d2i"];
    NSURL *dir = [root URLByAppendingPathComponent:base];
    NSURL *flat = [root URLByAppendingPathComponent:file];
    NSURL *nested = [dir URLByAppendingPathComponent:file];
    if (![names containsObject:base] || ![entry.pathExtension isEqualToString:@"swvault"] ||
        HLBIsSymlinkAtURL(entry) || HLBIsSymlinkAtURL(dir) || HLBIsSymlinkAtURL(flat) || HLBIsSymlinkAtURL(nested) ||
        HLBEntryExistsAtURL(flat) == HLBEntryExistsAtURL(nested)) return @"编年史侧文件与共享仓库无法唯一配对。";
    struct stat sideStat;
    if (lstat(entry.path.fileSystemRepresentation, &sideStat) != 0 || !S_ISREG(sideStat.st_mode) ||
        sideStat.st_nlink != 1 || sideStat.st_size > 1054728)
      return @"编年史侧文件不可读或超出大小上限。";

  }
  return nil;
}

static NSString *HLBImportSaveFolderWithBackupRoot(NSURL *selected, NSURL *workspace, NSURL *backupBase) {
  if (HLBIsAppOwnedFolder(selected, workspace)) {
    return @"error:所选文件夹是 App 自身的工作区或内置目录，不需要导入，请选择 D2R Mobile 的 save 文件夹。";
  }

  NSFileManager *fm = NSFileManager.defaultManager;
  NSURL *parent = [workspace URLByDeletingLastPathComponent];
  // A terminated import can leave a hidden partial copy behind. A new picker cannot
  // start while another one is active in this process, so these are stale.
  for (NSURL *entry in [fm contentsOfDirectoryAtURL:parent includingPropertiesForKeys:nil options:0 error:nil]) {
    if ([entry.lastPathComponent hasPrefix:@".save-import-"]) [fm removeItemAtURL:entry error:nil];
  }
  NSURL *staged = [parent URLByAppendingPathComponent:[@".save-import-" stringByAppendingString:[NSUUID UUID].UUIDString] isDirectory:YES];

  // A picked folder belongs to another app or a File Provider: keep its security scope open for
  // the whole read and stop it on every exit path.
  BOOL scoped = [selected startAccessingSecurityScopedResource];
  __block NSString *problem = nil;
  __block NSError *copyError = nil;
  __block NSInteger copiedSaves = 0;
  NSError *coordinateError = nil;
  NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
  [coordinator coordinateReadingItemAtURL:selected options:0 error:&coordinateError byAccessor:^(NSURL *readURL) {
    NSInteger scannedSaves = 0;
    HLBScanResult scan = HLBScanSaveFolder(readURL, &scannedSaves);
    problem = HLBImportScanErrorMessage(scan) ?: HLBCheckChroniclePair(readURL);
    if (problem) return;
    if (![fm createDirectoryAtURL:staged withIntermediateDirectories:YES attributes:nil error:&copyError]) return;
    HLBCopyFilteredSaveTree(readURL, staged, &copiedSaves, &copyError);
  }];
  if (scoped) [selected stopAccessingSecurityScopedResource];

  if (problem) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:problem];
  }
  NSError *error = coordinateError ?: copyError;
  if (error) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  NSInteger count = copiedSaves > 0 ? copiedSaves : HLBSaveCount(staged);
  if (!count) {
    [fm removeItemAtURL:staged error:nil];
    return @"error:所选 save 文件夹中没有 .d2s 或 .d2i 存档，请选择 D2R Mobile 的 save 文件夹。";
  }

  // Replace only after the entire source folder is safely staged. Preserve the
  // previous workspace in Application Support before switching over.
  NSURL *backup = [backupBase URLByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@", @((long long)[NSDate date].timeIntervalSince1970), [NSUUID UUID].UUIDString] isDirectory:YES];
  if (![fm createDirectoryAtURL:backup withIntermediateDirectories:YES attributes:nil error:&error]) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  // Preserve the monster art pack (resources/monsters, copied in via Files)
  // across item-art re-imports, which replace resources wholesale.
  NSURL *oldMonsters = [workspace URLByAppendingPathComponent:@"monsters" isDirectory:YES];
  NSURL *stagedMonsters = [staged URLByAppendingPathComponent:@"monsters" isDirectory:YES];
  if ([fm fileExistsAtPath:oldMonsters.path] && ![fm fileExistsAtPath:stagedMonsters.path]) {
    [fm copyItemAtURL:oldMonsters toURL:stagedMonsters error:nil];
  }
  BOOL hadWorkspace = [fm fileExistsAtPath:workspace.path];
  NSURL *old = [backup URLByAppendingPathComponent:@"save" isDirectory:YES];
  if (hadWorkspace && ![fm moveItemAtURL:workspace toURL:old error:&error]) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  if (![fm moveItemAtURL:staged toURL:workspace error:&error]) {
    if (hadWorkspace) [fm moveItemAtURL:old toURL:workspace error:nil];
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  return [NSString stringWithFormat:@"ok:%ld", (long)count];
}

static NSString *HLBImportSaveFolder(NSURL *selected, NSURL *workspace) {
  NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *backupBase = [support URLByAppendingPathComponent:@"import-backups" isDirectory:YES];
  return HLBImportSaveFolderWithBackupRoot(selected, workspace, backupBase);
}

static BOOL HLBWriteExportAtomically(NSData *data, NSURL *dstFile, BOOL isRollback, NSError **error) {
#ifdef HLB_PICKER_NO_UI
  if (hlb_test_write_hook && !hlb_test_write_hook(dstFile, isRollback, error)) {
    return NO;
  }
#else
  (void)isRollback;
#endif
  return [data writeToURL:dstFile options:NSDataWritingAtomic error:error];
}

static NSString *HLBRollbackExportWrites(NSFileManager *fm, NSArray<HLBExportUndoEntry *> *writtenJournal, NSArray<NSURL *> *createdDirs) {
  NSMutableArray<NSString *> *failures = [NSMutableArray array];
  for (NSInteger i = (NSInteger)writtenJournal.count - 1; i >= 0; i--) {
    HLBExportUndoEntry *entry = writtenJournal[(NSUInteger)i];
    NSError *rbError = nil;
    if (entry.existed) {
      if (!HLBWriteExportAtomically(entry.oldData, entry.dstFile, YES, &rbError)) {
        [failures addObject:[NSString stringWithFormat:@"%@: %@", entry.dstFile.lastPathComponent, rbError.localizedDescription ?: @"恢复失败"]];
      }
    } else if (HLBEntryExistsAtURL(entry.dstFile)) {
      if (![fm removeItemAtURL:entry.dstFile error:&rbError]) {
        [failures addObject:[NSString stringWithFormat:@"%@: %@", entry.dstFile.lastPathComponent, rbError.localizedDescription ?: @"清理失败"]];
      }
    }
  }
  for (NSInteger i = (NSInteger)createdDirs.count - 1; i >= 0; i--) {
    NSURL *dir = createdDirs[(NSUInteger)i];
    NSError *dirEnumErr = nil;
    NSArray<NSURL *> *remaining = [fm contentsOfDirectoryAtURL:dir includingPropertiesForKeys:nil options:0 error:&dirEnumErr];
    if (!remaining || dirEnumErr) {
      [failures addObject:[NSString stringWithFormat:@"%@: %@", dir.lastPathComponent, dirEnumErr.localizedDescription ?: @"无法检查新建目录"]];
      continue;
    }
    if (remaining.count == 0) {
      NSError *rmDirErr = nil;
      if (![fm removeItemAtURL:dir error:&rmDirErr]) {
        [failures addObject:[NSString stringWithFormat:@"%@: %@", dir.lastPathComponent, rmDirErr.localizedDescription ?: @"无法清理新建空目录"]];
      }
    } else {
      [failures addObject:[NSString stringWithFormat:@"%@: 新建目录非空未能清理", dir.lastPathComponent]];
    }
  }
  return failures.count ? [failures componentsJoinedByString:@"；"] : nil;
}

/// Validates that `selected` (as delivered to the write coordinator) is a genuine D2R Mobile
/// `save` folder itself (not an upper-level directory, mixed wrapper, symlinked path, or
/// unverifiable folder), then mirrors all game files with a rollback snapshot.
static NSString *HLBExportSaveFolderWithBackupRoot(NSURL *workspace, NSURL *selected, NSURL *exportBackupBase) {
  if (!exportBackupBase) return @"error:无法定位可取回的恢复快照目录，已取消导出。";
  if (HLBHasDirectSaveSubdir(workspace)) {
    return @"error:当前 App 工作区内存在嵌套的 save 子目录，已取消导出，请先重新导入 D2R Mobile 的 save 文件夹。";
  }
  if (HLBSaveCount(workspace) == 0) {
    return @"error:当前没有可导出的存档，请先导入有效的 save 文件夹。";
  }
  if (HLBIsAppOwnedFolder(selected, workspace)) {
    return @"error:不能将 save 导出到 App 自身的工作区或内置目录，请选择 D2R Mobile 的 save 文件夹本身。";
  }

  NSError *planError = nil;
  NSMutableArray<HLBExportPlanItem *> *plan = [NSMutableArray array];
  if (!HLBCollectExportPlan(workspace, @[], plan, &planError)) {
    return [@"error:" stringByAppendingString:planError.localizedDescription ?: @"读取待导出存档失败。"];
  }
  BOOL hasPlannedSave = NO;
  for (HLBExportPlanItem *item in plan) {
    if (item.isSaveCounted) { hasPlannedSave = YES; break; }
  }
  if (!hasPlannedSave) {
    return @"error:当前没有可导出的存档，请先导入有效的 save 文件夹。";
  }

  NSFileManager *fm = NSFileManager.defaultManager;
  for (NSURL *part = exportBackupBase; part.path.length > 1; part = part.URLByDeletingLastPathComponent) {
    struct stat st;
    if (lstat(part.path.fileSystemRepresentation, &st) == 0 && !S_ISDIR(st.st_mode)) {
      return @"error:恢复快照路径包含链接或非目录，已取消导出；请检查 HLB Export Recovery 文件夹。";
    }
  }
  NSURL *backupBatch = [exportBackupBase URLByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@", @((long long)[NSDate date].timeIntervalSince1970), [NSUUID UUID].UUIDString] isDirectory:YES];
  NSURL *snapshotDir = [backupBatch URLByAppendingPathComponent:@"save" isDirectory:YES];

  BOOL scoped = [selected startAccessingSecurityScopedResource];
  __block NSString *failureMessage = nil;
  __block BOOL keepSnapshot = NO;
  __block NSInteger exportedSaves = 0;
  NSError *coordWriteError = nil;
  NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];

  [coordinator coordinateWritingItemAtURL:selected options:NSFileCoordinatorWritingForMerging error:&coordWriteError byAccessor:^(NSURL *writeURL) {
    if (HLBIsAppOwnedFolder(writeURL, workspace)) {
      failureMessage = @"不能将 save 导出到 App 自身的工作区或内置目录，请选择 D2R Mobile 的 save 文件夹本身。";
      return;
    }

    // Re-validate the exact directory URL delivered by NSFileCoordinator inside the write lock.
    NSInteger targetSaves = 0;
    HLBScanResult scan = HLBScanSaveFolder(writeURL, &targetSaves);
    // 首次导出可选空 save，仍拒绝无法识别的非空目录。
    if (scan == HLBScanNoSaves && HLBIsSaveDirName(writeURL.lastPathComponent)) {
      NSArray *contents = [fm contentsOfDirectoryAtURL:writeURL includingPropertiesForKeys:nil
                                            options:NSDirectoryEnumerationSkipsHiddenFiles error:nil];
      if (contents && contents.count == 0) scan = HLBScanOK;
    }
    NSString *scanErr = HLBExportScanErrorMessage(scan);
    if (scanErr) {
      failureMessage = scanErr;
      return;
    }

    failureMessage = HLBCheckChroniclePair(workspace);
    if (failureMessage) return;

    NSString *rootCompPath = HLBComparablePath(writeURL);
    if (!rootCompPath.length) {
      failureMessage = @"无法解析所选目标目录路径，已取消导出。";
      return;
    }

    // Pre-flight check every planned destination subpath for symlinks, path escapes, or type
    // mismatches BEFORE snapshotting or overwriting any file.
    NSMutableArray<HLBExportPlanItem *> *writes = [NSMutableArray array];
    for (HLBExportPlanItem *item in plan) {
      NSURL *cur = writeURL;
      BOOL missingAncestor = NO;
      for (NSUInteger i = 0; i + 1 < item.components.count; i++) {
        cur = [cur URLByAppendingPathComponent:item.components[i] isDirectory:YES];
        if (missingAncestor) continue;
        if (HLBIsSymlinkAtURL(cur)) {
          failureMessage = @"目标 save 目录内包含符号链接子目录，已取消导出以防写到目录外。";
          return;
        }
        if (HLBEntryExistsAtURL(cur)) {
          BOOL subIsDir = NO;
          if (![fm fileExistsAtPath:cur.path isDirectory:&subIsDir] || !subIsDir) {
            failureMessage = [NSString stringWithFormat:@"目标路径 %@ 不是目录，已取消导出。", item.components[i]];
            return;
          }
          if (!HLBPathIsSameOrInside(HLBComparablePath(cur), rootCompPath)) {
            failureMessage = @"目标子目录解析到了选中目录之外，已取消导出。";
            return;
          }
        } else {
          missingAncestor = YES;
        }
      }

      NSString *leaf = item.components.lastObject;
      NSURL *dstFile = [cur URLByAppendingPathComponent:leaf isDirectory:NO];

      if (!missingAncestor) {
        if (HLBIsSymlinkAtURL(dstFile)) {
          failureMessage = [NSString stringWithFormat:@"目标文件 %@ 是符号链接，已取消导出以防写到目录外。", leaf];
          return;
        }
        if (HLBEntryExistsAtURL(dstFile)) {
          BOOL dstIsDir = NO;
          [fm fileExistsAtPath:dstFile.path isDirectory:&dstIsDir];
          if (dstIsDir) {
            failureMessage = [NSString stringWithFormat:@"目标位置 %@ 已有同名目录，已取消导出。", leaf];
            return;
          }
          if (!HLBPathIsSameOrInside(HLBComparablePath(dstFile), rootCompPath)) {
            failureMessage = @"目标文件路径解析到了选中目录之外，已取消导出。";
            return;
          }

        }
      }

      [writes addObject:item];
    }

    // Persist a complete recoverable snapshot of the target save directory BEFORE the first write.
    NSError *snapErr = nil;
    if (![fm createDirectoryAtURL:snapshotDir withIntermediateDirectories:YES attributes:nil error:&snapErr] ||
        !HLBSnapshotTargetTree(writeURL, snapshotDir, &snapErr)) {
      failureMessage = [NSString stringWithFormat:@"导出前备份目标存档失败（%@），已取消写入。", snapErr.localizedDescription ?: @"无法创建备份"];
      return;
    }

    // 仅清理已进入快照的普通游戏文件。隐藏项、宝库、链接及临时文件不参与。
    NSMutableSet<NSString *> *wanted = [NSMutableSet set];
    for (HLBExportPlanItem *item in writes) {
      NSString *key = [NSString pathWithComponents:item.components].precomposedStringWithCanonicalMapping.lowercaseString;
      if ([wanted containsObject:key]) {
        failureMessage = @"来源存档中存在同名或仅大小写不同的路径，已取消导出。";
        return;
      }
      [wanted addObject:key];
    }
    NSArray<NSString *> *previous = [fm subpathsOfDirectoryAtPath:snapshotDir.path error:&snapErr];
    if (!previous) {
      failureMessage = @"无法核实目标快照，已取消导出。";
      return;
    }
    NSMutableArray<HLBExportUndoEntry *> *writtenJournal = [NSMutableArray array];
    NSMutableArray<NSURL *> *createdDirs = [NSMutableArray array];

    for (HLBExportPlanItem *item in writes) {
      NSURL *dir = writeURL;
      for (NSUInteger i = 0; i + 1 < item.components.count; i++) {
        dir = [dir URLByAppendingPathComponent:item.components[i] isDirectory:YES];
        if (!HLBEntryExistsAtURL(dir)) {
          NSError *mkdirErr = nil;
          if (![fm createDirectoryAtURL:dir withIntermediateDirectories:NO attributes:nil error:&mkdirErr]) {
            NSString *rb = HLBRollbackExportWrites(fm, writtenJournal, createdDirs);
            NSString *cause = mkdirErr.localizedDescription ?: @"创建目录失败";
            if (rb) {
              keepSnapshot = YES;
              failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），回滚部分文件或清理目录时也失败（%@）；完整目标原档已保留在 %@。请在「文件」→「我的 iPhone」→「Horadric Loot Box」→「HLB Export Recovery」→「export-backups」中复制对应批次的整个 save 文件夹取回，勿混合单个文件", cause, rb, snapshotDir.path];
            } else {
              failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），已取消并恢复目标目录原状。", cause];
            }
            return;
          }
          [createdDirs addObject:dir];
        }
      }

      NSURL *dstFile = [dir URLByAppendingPathComponent:item.components.lastObject isDirectory:NO];
      BOOL existed = HLBEntryExistsAtURL(dstFile);
      NSData *oldData = nil;
      if (existed) {
        NSError *readOldErr = nil;
        oldData = [NSData dataWithContentsOfURL:dstFile options:0 error:&readOldErr];
        if (!oldData) {
          NSString *rb = HLBRollbackExportWrites(fm, writtenJournal, createdDirs);
          NSString *cause = readOldErr.localizedDescription ?: @"无法读取原目标文件用于回滚";
          if (rb) {
            keepSnapshot = YES;
            failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），回滚部分文件或清理目录时也失败（%@）；完整目标原档已保留在 %@。请在「文件」→「我的 iPhone」→「Horadric Loot Box」→「HLB Export Recovery」→「export-backups」中复制对应批次的整个 save 文件夹取回，勿混合单个文件", cause, rb, snapshotDir.path];
          } else {
            failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），已取消并恢复目标目录原状。", cause];
          }
          return;
        }
      }

      NSError *writeErr = nil;
      if (!HLBWriteExportAtomically(item.data, dstFile, NO, &writeErr)) {
        NSString *rb = HLBRollbackExportWrites(fm, writtenJournal, createdDirs);
        NSString *cause = writeErr.localizedDescription ?: @"写入目标文件失败";
        if (rb) {
          keepSnapshot = YES;
          failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），回滚部分文件或清理目录时也失败（%@）；完整目标原档已保留在 %@。请在「文件」→「我的 iPhone」→「Horadric Loot Box」→「HLB Export Recovery」→「export-backups」中复制对应批次的整个 save 文件夹取回，勿混合单个文件", cause, rb, snapshotDir.path];
        } else {
          failureMessage = [NSString stringWithFormat:@"导出中途失败（%@），已取消并恢复目标目录原状。", cause];
        }
        return;
      }

      HLBExportUndoEntry *undo = [HLBExportUndoEntry new];
      undo.dstFile = dstFile;
      undo.existed = existed;
      undo.oldData = oldData;
      [writtenJournal addObject:undo];
      if (item.isSaveCounted) exportedSaves++;
    }

    // 全部新文件写成功后再移除多余文件，清理失败时一并回滚。
    NSMutableArray<NSURL *> *dirs = [NSMutableArray array];
    for (NSString *relative in previous) {
      if ([wanted containsObject:relative.precomposedStringWithCanonicalMapping.lowercaseString]) continue;
      NSURL *backup = [snapshotDir URLByAppendingPathComponent:relative];
      NSURL *dst = [writeURL URLByAppendingPathComponent:relative];
      BOOL directory = NO;
      [fm fileExistsAtPath:backup.path isDirectory:&directory];
      if (directory) {
        [dirs addObject:dst];
        continue;
      }
      NSError *removeError = nil;
      NSData *original = [NSData dataWithContentsOfURL:backup options:0 error:&removeError];
      struct stat st;
      if (!original || !HLBPathIsSameOrInside(HLBComparablePath(dst), rootCompPath) ||
          lstat(dst.path.fileSystemRepresentation, &st) != 0 || !S_ISREG(st.st_mode) ||
          ![fm contentsEqualAtPath:backup.path andPath:dst.path] || unlink(dst.path.fileSystemRepresentation) != 0) {
        NSString *rb = HLBRollbackExportWrites(fm, writtenJournal, createdDirs);
        keepSnapshot = YES;
        failureMessage = [NSString stringWithFormat:@"清理旧文件 %@ 失败，%@。原始快照保留在 %@。",
                          relative, rb ?: @"已回滚本次写入", snapshotDir.path];
        return;
      }
      HLBExportUndoEntry *undo = [HLBExportUndoEntry new];
      undo.dstFile = dst;
      undo.existed = YES;
      undo.oldData = original;
      [writtenJournal addObject:undo];
    }
    for (HLBExportPlanItem *item in writes) {
      NSURL *dst = [writeURL URLByAppendingPathComponent:[NSString pathWithComponents:item.components]];
      if (HLBIsSymlinkAtURL(dst) || ![item.data isEqualToData:[NSData dataWithContentsOfURL:dst]]) {
        NSString *rb = HLBRollbackExportWrites(fm, writtenJournal, createdDirs);
        keepSnapshot = YES;
        failureMessage = [NSString stringWithFormat:@"导出后复读失败，%@。原始快照保留在 %@。", rb ?: @"已回滚本次写入", snapshotDir.path];
        return;
      }
    }
    // 仅删除空目录，绝不递归移除未纳入快照的内容。
    for (NSURL *dir in [dirs reverseObjectEnumerator]) {
      if (HLBPathIsSameOrInside(HLBComparablePath(dir), rootCompPath)) rmdir(dir.path.fileSystemRepresentation);
    }
  }];

  if (scoped) [selected stopAccessingSecurityScopedResource];
  if (!keepSnapshot && [fm fileExistsAtPath:backupBatch.path]) {
    [fm removeItemAtURL:backupBatch error:nil];
  }

  if (failureMessage) {
    return [@"error:" stringByAppendingString:failureMessage];
  }
  if (coordWriteError) {
    return [@"error:" stringByAppendingString:coordWriteError.localizedDescription];
  }
  return [NSString stringWithFormat:@"ok:%ld", (long)exportedSaves];
}

static NSURL *HLBExportRecoveryRoot(NSURL *documents) {
  // Foundation may abbreviate /private/var back to /var on Apple platforms.
  // Resolve only the OS-owned Documents root using realpath; never resolve the
  // user-visible recovery subdirectory, whose links must be rejected below.
  char *resolved = realpath(documents.path.fileSystemRepresentation, NULL);
  if (!resolved) return nil;
  NSURL *root = [NSURL fileURLWithPath:[NSString stringWithUTF8String:resolved] isDirectory:YES];
  free(resolved);
  return [[root URLByAppendingPathComponent:@"HLB Export Recovery" isDirectory:YES] URLByAppendingPathComponent:@"export-backups" isDirectory:YES];
}

static NSString *HLBExportSaveFolder(NSURL *workspace, NSURL *selected) {
  NSURL *documents = [NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  return HLBExportSaveFolderWithBackupRoot(workspace, selected, HLBExportRecoveryRoot(documents));
}

static NSURL *HLBArtRoot(NSURL *selected) {
  NSFileManager *fm = NSFileManager.defaultManager;
  for (NSString *suffix in @[@"", @"hd", @"data/hd", @"data/data/hd"]) {
    NSURL *root = suffix.length ? [selected URLByAppendingPathComponent:suffix isDirectory:YES] : selected;
    BOOL isDirectory = NO;
    NSURL *items = [root URLByAppendingPathComponent:@"global/ui/items" isDirectory:YES];
    if ([fm fileExistsAtPath:items.path isDirectory:&isDirectory] && isDirectory &&
        [fm fileExistsAtPath:[root URLByAppendingPathComponent:@"items/items.json"].path]) return root;
  }
  return nil;
}

static NSInteger HLBArtCount(NSURL *folder) {
  NSInteger count = 0;
  NSDirectoryEnumerator<NSURL *> *files = [NSFileManager.defaultManager enumeratorAtURL:folder includingPropertiesForKeys:nil options:NSDirectoryEnumerationSkipsHiddenFiles errorHandler:nil];
  for (NSURL *file in files) if ([file.pathExtension.lowercaseString isEqualToString:@"sprite"]) count++;
  return count;
}

static NSString *HLBImportArt(NSURL *selected, NSURL *workspace) {
  BOOL scoped = [selected startAccessingSecurityScopedResource];
  NSFileManager *fm = NSFileManager.defaultManager;
  NSURL *parent = [workspace URLByDeletingLastPathComponent];
  // A terminated import can leave a hidden partial copy. A new picker cannot
  // start while another one is active in this process, so these are stale.
  for (NSURL *entry in [fm contentsOfDirectoryAtURL:parent includingPropertiesForKeys:nil options:0 error:nil]) {
    if ([entry.lastPathComponent hasPrefix:@".resources-import-"]) [fm removeItemAtURL:entry error:nil];
  }
  NSURL *staged = [parent URLByAppendingPathComponent:[@".resources-import-" stringByAppendingString:[NSUUID UUID].UUIDString] isDirectory:YES];
  __block NSError *copyError = nil;
  __block BOOL validSource = YES;
  NSError *coordinateError = nil;
  NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
  [coordinator coordinateReadingItemAtURL:selected options:0 error:&coordinateError byAccessor:^(NSURL *readURL) {
    NSURL *root = HLBArtRoot(readURL);
    if (!root) { validSource = NO; return; }
    NSURL *targetItems = [staged URLByAppendingPathComponent:@"hd/global/ui/items" isDirectory:YES];
    NSURL *targetJson = [staged URLByAppendingPathComponent:@"hd/items" isDirectory:YES];
    if (![fm createDirectoryAtURL:[targetItems URLByDeletingLastPathComponent] withIntermediateDirectories:YES attributes:nil error:&copyError] ||
        ![fm createDirectoryAtURL:targetJson withIntermediateDirectories:YES attributes:nil error:&copyError]) return;
    if (![fm copyItemAtURL:[root URLByAppendingPathComponent:@"global/ui/items" isDirectory:YES] toURL:targetItems error:&copyError]) return;
    for (NSString *name in @[@"items.json", @"uniques.json", @"sets.json"]) {
      NSURL *source = [[root URLByAppendingPathComponent:@"items" isDirectory:YES] URLByAppendingPathComponent:name];
      if ([fm fileExistsAtPath:source.path]) {
        if (![fm copyItemAtURL:source toURL:[targetJson URLByAppendingPathComponent:name] error:&copyError]) return;
      }
    }
  }];
  if (scoped) [selected stopAccessingSecurityScopedResource];
  NSError *error = coordinateError ?: copyError;
  if (!validSource || error) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription ?: @"请选择包含 hd/global/ui/items 和 hd/items/items.json 的资源目录。"];
  }
  NSInteger count = HLBArtCount([staged URLByAppendingPathComponent:@"hd/global/ui/items" isDirectory:YES]);
  if (!count) {
    [fm removeItemAtURL:staged error:nil];
    return @"error:所选目录没有 .sprite 图片资源。";
  }

  NSURL *support = [fm URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *backup = [[support URLByAppendingPathComponent:@"import-backups" isDirectory:YES]
    URLByAppendingPathComponent:[NSString stringWithFormat:@"%@-%@", @((long long)[NSDate date].timeIntervalSince1970), [NSUUID UUID].UUIDString] isDirectory:YES];
  if (![fm createDirectoryAtURL:backup withIntermediateDirectories:YES attributes:nil error:&error]) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  // Preserve the monster art pack (resources/monsters, copied in via Files)
  // across item-art re-imports, which replace resources wholesale.
  NSURL *oldMonsters = [workspace URLByAppendingPathComponent:@"monsters" isDirectory:YES];
  NSURL *stagedMonsters = [staged URLByAppendingPathComponent:@"monsters" isDirectory:YES];
  if ([fm fileExistsAtPath:oldMonsters.path] && ![fm fileExistsAtPath:stagedMonsters.path]) {
    [fm copyItemAtURL:oldMonsters toURL:stagedMonsters error:nil];
  }
  BOOL hadWorkspace = [fm fileExistsAtPath:workspace.path];
  NSURL *old = [backup URLByAppendingPathComponent:@"resources" isDirectory:YES];
  if (hadWorkspace && ![fm moveItemAtURL:workspace toURL:old error:&error]) {
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  if (![fm moveItemAtURL:staged toURL:workspace error:&error]) {
    if (hadWorkspace) [fm moveItemAtURL:old toURL:workspace error:nil];
    [fm removeItemAtURL:staged error:nil];
    return [@"error:" stringByAppendingString:error.localizedDescription];
  }
  return [NSString stringWithFormat:@"ok:%ld", (long)count];
}

#ifndef HLB_PICKER_NO_UI

@interface HLBSyncPicker : NSObject <UIDocumentPickerDelegate>
@property(nonatomic, strong) NSURL *workspace;
@property(nonatomic, assign) BOOL importing;
@property(nonatomic, assign) NSInteger mode;
@property(nonatomic, assign) BOOL done;
@property(nonatomic, assign) HLBSyncCallback callback;
@property(nonatomic, assign) void *context;
- (void)finish:(NSString *)result;
@end

static HLBSyncPicker *activePicker;

@implementation HLBSyncPicker

- (void)finish:(NSString *)result {
  // The Rust side frees the callback context on the first result; a second one would be a double free.
  if (self.done) return;
  self.done = YES;
  self.callback(self.context, result.UTF8String);
  activePicker = nil;
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
  [self finish:@"cancel"];
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
  NSURL *selected = urls.firstObject;
  if (!selected) { [self finish:@"cancel"]; return; }
  if (self.mode == 2) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      NSString *result = HLBImportArt(selected, self.workspace);
      dispatch_async(dispatch_get_main_queue(), ^{ [self finish:result]; });
    });
    return;
  }
  if (!self.importing) {
    // Save export: validate that `selected` is D2R Mobile's `save` directory itself, then write
    // workspace game saves directly into it (never creating a nested `save` folder or copying vaults).
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      NSString *result = HLBExportSaveFolder(self.workspace, selected);
      dispatch_async(dispatch_get_main_queue(), ^{
        [self finish:result];
      });
    });
    return;
  }

  // Save import: validate and copy off the main thread. Both steps touch a folder that may belong
  // to another app or a File Provider, and doing that synchronously here used to freeze the UI.
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSString *result = HLBImportSaveFolder(selected, self.workspace);
    dispatch_async(dispatch_get_main_queue(), ^{
      [self finish:result];
    });
  });
}

@end

extern "C" void hlb_sync_save_folder(int mode, const char *workspacePath, HLBSyncCallback callback, void *context) {
  NSString *path = [NSString stringWithUTF8String:workspacePath];
  dispatch_async(dispatch_get_main_queue(), ^{
    if (activePicker) { callback(context, "error:已有文件选择窗口打开"); return; }
    NSURL *workspace = [NSURL fileURLWithPath:path isDirectory:YES];
    if (mode == 1 && HLBSaveCount(workspace) == 0) {
      callback(context, "error:当前没有可导出的存档，请先导入 save 文件夹。");
      return;
    }
    HLBSyncPicker *pickerDelegate = [HLBSyncPicker new];
    pickerDelegate.workspace = workspace;
    pickerDelegate.importing = mode == 0;
    pickerDelegate.mode = mode;
    pickerDelegate.callback = callback;
    pickerDelegate.context = context;
    activePicker = pickerDelegate;
    // Always pick the target `save` folder itself (`asCopy:NO`) for both import and export so
    // export writes directly into D2R Mobile's `save` folder instead of creating a nested `save/`.
    UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeFolder] asCopy:NO];
    picker.delegate = pickerDelegate;
    picker.modalPresentationStyle = UIModalPresentationFullScreen;
    UIViewController *presenter = nil;
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
      if (![scene isKindOfClass:UIWindowScene.class]) continue;
      for (UIWindow *window in ((UIWindowScene *)scene).windows) {
        if (window.isKeyWindow) { presenter = window.rootViewController; break; }
      }
      if (presenter) break;
    }
    if (!presenter) {
      activePicker = nil;
      callback(context, "error:无法打开文件选择窗口");
      return;
    }
    while (presenter.presentedViewController) presenter = presenter.presentedViewController;
    [presenter presentViewController:picker animated:YES completion:nil];
  });
}

#endif
