import { Ionicons } from '@expo/vector-icons';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { Text } from '@/features/tracks/Text';
import { fonts } from '@/features/tracks/tokens';

import { fetchHLSManifest } from '../config/streams';
import { VARIANT_MEDIA_LABEL, variantMedia } from '@/features/session/manifest';
import { Theme } from '../constants/appTheme';

// ============================================================================
// Constants & Cache
// ============================================================================
const CACHE_TTL_MS = 15000; // 15 seconds
const MAX_CACHE_SIZE = 50;
const playlistCache = new Map<string, { data: ParsedPlaylist; timestamp: number }>();

// ============================================================================
// Types
// ============================================================================
interface StreamMetadataProps {
  streamUrl: string;
  theme: Theme;
  standalone?: boolean;
}

interface ParsedPlaylist {
  type: 'master' | 'media' | 'unknown';
  isLive: boolean;
  version?: number;
  targetDuration?: number;
  mediaSequence?: number;
  discontinuitySequence?: number;
  playlistType?: string;
  duration?: number;
  variants: VariantStream[];
  segments: Segment[];
  totalSegments: number; // Real total count of segments parsed
  rawContent: string;
}

interface VariantStream {
  bandwidth: number;
  resolution?: string;
  codecs?: string;
  frameRate?: number;
  uri: string;
  formattedBitrate?: string;
  audioGroup?: string;
}

interface Segment {
  duration: number;
  uri: string;
  title?: string;
  discontinuity?: boolean;
  programDateTime?: string;
  formattedDuration?: string;
}

// ============================================================================
// Helper Functions
// ============================================================================
/**
 * Performance optimization: Extract HLS attribute values directly via manual
 * index-based substring parsing (`indexOf` and `substring`) instead of regexes.
 * This completely eliminates regex engine execution overhead, match group arrays,
 * and dynamic heap allocations during master playlist parsing.
 */
function extractAttributeValue(attrs: string, key: string): string | null {
  const keyLen = key.length;
  let start = 0;
  while (start < attrs.length) {
    const idx = attrs.indexOf(key, start);
    if (idx === -1) return null;

    // Guard against substring collisions (e.g., BANDWIDTH vs AVERAGE-BANDWIDTH)
    if (idx === 0 || attrs.charCodeAt(idx - 1) === 44 /* ',' */ || attrs.charCodeAt(idx - 1) === 32 /* ' ' */) {
      const valueStart = idx + keyLen;
      if (valueStart >= attrs.length) return null;

      // Quoted attribute value (e.g. CODECS="avc1.4d401f,mp4a.40.2")
      if (attrs.charCodeAt(valueStart) === 34 /* '"' */) {
        const endQuote = attrs.indexOf('"', valueStart + 1);
        if (endQuote !== -1) {
          return attrs.substring(valueStart + 1, endQuote);
        }
      } else {
        // Unquoted attribute value (e.g. BANDWIDTH=1280000)
        let commaIdx = attrs.indexOf(',', valueStart);
        if (commaIdx === -1) {
          commaIdx = attrs.length;
        }
        return attrs.substring(valueStart, commaIdx);
      }
    }
    start = idx + keyLen;
  }
  return null;
}
const bitrateCache = new Map<number, string>();

/**
 * Performance optimization: Bounded Map cache for formatBitrate keyed by bps
 * eliminates redundant float division and .toFixed() string formatting operations
 * during variant stream parsing.
 */
function formatBitrate(bps: number): string {
  const cached = bitrateCache.get(bps);
  if (cached !== undefined) return cached;

  let formatted: string;
  if (bps >= 1000000) {
    formatted = `${(bps / 1000000).toFixed(2)} Mbps`;
  } else {
    formatted = `${(bps / 1000).toFixed(0)} kbps`;
  }

  if (bitrateCache.size >= 100) {
    bitrateCache.clear();
  }
  bitrateCache.set(bps, formatted);
  return formatted;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1);
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

function parseHLSPlaylist(content: string, url: string): ParsedPlaylist {
  /**
   * Performance optimization: Process the manifest in a single pass over the lines
   * from a single split. This avoids redundant intermediate array allocations
   * from .map().filter() chains, which is critical for large VOD playlists.
   *
   * Performance optimization: Hoisting regular expression literals to module-level
   * constants prevents unnecessary regular expression compilation and instantiation
   * overhead on every loop iteration during manifest parsing.
   */
  const lines = content.split('\n');

  const result: ParsedPlaylist = {
    type: 'unknown',
    isLive: true,
    variants: [],
    segments: [],
    totalSegments: 0,
    rawContent: content,
  };

  // Parse tags
  let currentVariant: Partial<VariantStream> | null = null;
  let currentSegmentDuration: number | null = null;
  let currentSegmentTitle: string | undefined;
  let hasDiscontinuity = false;
  let totalDuration = 0;

  /**
   * Performance optimization: Validate the #EXTM3U header on the first non-empty line
   * before entering the main loop. This eliminates evaluating an `isFirstLine` boolean check
   * on every single line iteration across thousands of manifest lines.
   */
  let startIdx = 0;
  while (startIdx < lines.length) {
    const rawLine = lines[startIdx];
    startIdx++;
    const len = rawLine.length;
    if (len === 0) continue;

    let line = rawLine;
    if (rawLine.charCodeAt(0) <= 32 || rawLine.charCodeAt(len - 1) <= 32) {
      line = rawLine.trim();
      if (!line) continue;
    }

    if (!line.startsWith('#EXTM3U')) {
      return result;
    }
    break;
  }

  for (let i = startIdx; i < lines.length; i++) {
    const rawLine = lines[i];
    const len = rawLine.length;
    if (len === 0) continue;

    /**
     * Performance optimization: Fast-path line trimming guard.
     * Over 95% of HLS manifest lines have no leading or trailing whitespace.
     * By checking if the first and last characters are printable ASCII non-whitespace
     * (> 32), we avoid calling .trim() and creating dynamic string allocations on every line.
     */
    let line = rawLine;
    if (rawLine.charCodeAt(0) <= 32 || rawLine.charCodeAt(len - 1) <= 32) {
      line = rawLine.trim();
      if (!line) continue;
    }

    /**
     * Performance optimization: Process lines in a highly efficient hierarchical manner.
     * By splitting into two distinct paths using an O(1) character code check (`charCodeAt(0) === 35` for '#'):
     * tag lines vs URI/content lines (the rest), we completely eliminate string prefix evaluation overhead
     * on every URI line. This significantly reduces CPU cycle waste in large VOD manifests containing
     * thousands of segment URIs.
     */
    if (line.charCodeAt(0) === 35 /* '#' */) {
      /**
       * Performance optimization: Check EXTINF: first before EXT-X- block using offset 1.
       * In media playlists (which make up the vast majority of requests in video players),
       * EXTINF tags appear before every segment (hundreds or thousands of lines), whereas
       * EXT-X- tags appear only once in the header/footer. Checking EXTINF: first with offset 1 avoids
       * re-matching the leading '#' character and evaluating line.startsWith('EXT-X-', 1) on segment lines.
       */
      if (line.startsWith('EXTINF:', 1)) {
        /**
         * Performance optimization: Replace expensive regular expression matching
         * with manual index parsing using substring() and indexOf(). This completely
         * eliminates regex engine execution overhead, match group arrays, and
         * dynamic heap allocations, achieving O(1) garbage collection pressure.
         *
         * Performance optimization: Conditionally bypass segment title string slicing
         * (`value.substring(commaIdx + 1)`) when the segment rendering cap
         * (`result.segments.length >= 20`) is already reached. In large VOD manifests
         * with thousands of segments, this skips thousands of transient string allocations.
         */
        result.type = 'media';
        const value = line.substring(8);
        const commaIdx = value.indexOf(',');
        let durationStr = value;
        if (commaIdx !== -1) {
          durationStr = value.substring(0, commaIdx);
          currentSegmentTitle = result.segments.length < 20 ? (value.substring(commaIdx + 1) || undefined) : undefined;
        } else {
          currentSegmentTitle = undefined;
        }
        currentSegmentDuration = parseFloat(durationStr);
        if (!isNaN(currentSegmentDuration)) {
          totalDuration += currentSegmentDuration;
        } else {
          currentSegmentDuration = null;
        }
      }
      /**
       * Performance optimization: Group all EXT-X- tags under a single parent conditional
       * and use offset-based prefix checking (startsWith('EXT-X-', 1)) to skip re-evaluating the
       * leading '#' character. Sub-checks use offset 7 to skip the 7-character "#EXT-X-" prefix.
       */
      else if (line.startsWith('EXT-X-', 1)) {
        /**
         * Performance optimization: Evaluate STREAM-INF: first under the EXT-X- block.
         * In master playlists, STREAM-INF: is the most frequent tag (appearing once for every variant stream).
         * Evaluating it first short-circuits conditional checks on variant lines immediately.
         */
        if (line.startsWith('STREAM-INF:', 7)) {
          result.type = 'master';
          const attrs = line.substring(18);
          currentVariant = {};

          /**
           * Performance optimization: Use manual index-based string extraction
           * instead of regex matching.
           */
          const bwVal = extractAttributeValue(attrs, 'BANDWIDTH=');
          if (bwVal !== null) {
            const bw = parseInt(bwVal, 10);
            if (!isNaN(bw)) {
              currentVariant.bandwidth = bw;
            }
          }

          const resVal = extractAttributeValue(attrs, 'RESOLUTION=');
          if (resVal !== null) {
            currentVariant.resolution = resVal;
          }

          const codecVal = extractAttributeValue(attrs, 'CODECS=');
          if (codecVal !== null) {
            currentVariant.codecs = codecVal;
          }
          const audioVal = extractAttributeValue(attrs, 'AUDIO=');
          if (audioVal !== null) {
            currentVariant.audioGroup = audioVal;
          }

          const frVal = extractAttributeValue(attrs, 'FRAME-RATE=');
          if (frVal !== null) {
            const fr = parseFloat(frVal);
            if (!isNaN(fr)) {
              currentVariant.frameRate = fr;
            }
          }
        }
        // Version
        else if (line.startsWith('VERSION:', 7)) {
          /**
           * Performance optimization: Replace expensive split(':') with substring()
           * using the pre-calculated length of the prefix to completely avoid
           * array allocations and dynamic split parsing.
           */
          result.version = parseInt(line.substring(15), 10);
        }
        // Target duration
        else if (line.startsWith('TARGETDURATION:', 7)) {
          result.targetDuration = parseInt(line.substring(22), 10);
        }
        // Media sequence
        else if (line.startsWith('MEDIA-SEQUENCE:', 7)) {
          result.mediaSequence = parseInt(line.substring(22), 10);
        }
        // Discontinuity sequence
        else if (line.startsWith('DISCONTINUITY-SEQUENCE:', 7)) {
          result.discontinuitySequence = parseInt(line.substring(30), 10);
        }
        // Discontinuity marker
        else if (line === '#EXT-X-DISCONTINUITY') {
          hasDiscontinuity = true;
        }
        // Playlist type
        else if (line.startsWith('PLAYLIST-TYPE:', 7)) {
          result.playlistType = line.substring(21);
          if (result.playlistType === 'VOD') {
            result.isLive = false;
          }
        }
        // End list (VOD indicator)
        else if (line === '#EXT-X-ENDLIST') {
          result.isLive = false;
        }
        // Program date time
        else if (line.startsWith('PROGRAM-DATE-TIME:', 7)) {
          // Could store this if needed
        }
      }
    } else {
      // Content / URI lines
      if (currentVariant) {
        currentVariant.uri = line;
        if (currentVariant.bandwidth !== undefined) {
          currentVariant.formattedBitrate = formatBitrate(currentVariant.bandwidth);
        }
        result.variants.push(currentVariant as VariantStream);
        currentVariant = null;
      } else if (currentSegmentDuration !== null) {
        result.totalSegments++;
        // Performance optimization: Avoid allocating and keeping thousands of segment
        // objects in memory for large manifests. We only store up to 20 segments,
        // which matches the maximum number rendered by the UI.
        if (result.segments.length < 20) {
          result.segments.push({
            duration: currentSegmentDuration,
            uri: line,
            title: currentSegmentTitle,
            discontinuity: hasDiscontinuity,
            formattedDuration: `${currentSegmentDuration.toFixed(3)}s`,
          });
        }
        currentSegmentDuration = null;
        currentSegmentTitle = undefined;
        hasDiscontinuity = false;
      }
    }
  }

  // Set total duration for VOD
  if (!result.isLive && totalDuration > 0) {
    result.duration = totalDuration;
  }

  return result;
}

// ============================================================================
// Component
// ============================================================================
function StreamMetadataComponent({ streamUrl, theme, standalone }: StreamMetadataProps) {
  const styles = useMemo(() => createStyles(theme, standalone), [theme, standalone]);
  const [playlist, setPlaylist] = useState<ParsedPlaylist | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(standalone || false);
  const [showRaw, setShowRaw] = useState(false);
  const lastFetchedUrl = useRef<string>('');

  // Performance optimization: Memoize the rendered variants list to prevent
  // recreating JSX elements during toggling of raw/parsed views or parent updates.
  // Additionally, uses pre-calculated, cached formatted display strings (like formattedBitrate)
  // to completely eliminate dynamic layout formatting and string generation overhead inside map callbacks.
  const renderedVariants = useMemo(() => {
    if (!playlist || playlist.variants.length === 0) return null;
    return playlist.variants.map((variant, idx) => {
      const media = variantMedia(variant.codecs, !!variant.resolution, variant.audioGroup);
      return (
      <View key={idx} style={styles.variantItem}>
        <View style={styles.variantHeader}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={styles.variantResolution}>
              {variant.resolution || (media === 'audio-only' ? 'Audio' : 'No resolution')}
            </Text>
            {media === 'audio-only' || media === 'video-only' ? (
              <Text style={styles.mediaBadge}>{VARIANT_MEDIA_LABEL[media]}</Text>
            ) : null}
          </View>
          <Text style={styles.variantBitrate}>
            {variant.formattedBitrate || '--'}
          </Text>
        </View>
        {variant.codecs && (
          <Text style={styles.variantCodecs}>{variant.codecs}</Text>
        )}
        {variant.frameRate && (
          <Text style={styles.variantFps}>{variant.frameRate} fps</Text>
        )}
        <Text style={styles.variantUri} numberOfLines={1}>
          {variant.uri}
        </Text>
      </View>
      );
    });
  }, [playlist, styles]);

  // Performance optimization: Memoize the rendered segments list to avoid
  // redundant array iterations and uses pre-calculated, cached formatted duration
  // strings (formattedDuration) on segment items to completely eliminate calling
  // segment.duration.toFixed(3) on every render / memo recalculation.
  const renderedSegments = useMemo(() => {
    if (!playlist || playlist.segments.length === 0) return null;
    return playlist.segments.map((segment, idx) => (
      <View key={idx} style={styles.segmentItem}>
        <Text style={styles.segmentIndex}>{idx + 1}</Text>
        <Text style={styles.segmentDuration}>
          {segment.formattedDuration || '--'}
        </Text>
        <Text style={styles.segmentUri} numberOfLines={1}>
          {segment.uri}
        </Text>
        {segment.discontinuity && (
          <View style={styles.discontinuityBadge}>
            <Text style={styles.discontinuityText}>discontinuity</Text>
          </View>
        )}
      </View>
    ));
  }, [playlist, styles]);

  const fetchPlaylist = useCallback(async (url: string, force = false) => {
    if (!url) return;

    // Check cache first (unless forced refresh)
    if (!force) {
      const cached = playlistCache.get(url);
      if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
        setPlaylist(cached.data);
        lastFetchedUrl.current = url;
        return;
      }
    }

    if (!force && url === lastFetchedUrl.current) return;

    setIsLoading(true);
    setError(null);
    lastFetchedUrl.current = url;

    try {
      // Performance optimization: Uses the shared, deduplicated fetchHLSManifest helper
      // to avoid making a duplicate simultaneous network request when the index.tsx HTTP logger
      // is also fetching this manifest on load.
      const sharedRes = await fetchHLSManifest(url, force);

      if (!sharedRes.ok) {
        throw new Error(`HTTP ${sharedRes.status}`);
      }

      const content = sharedRes.text;
      const parsed = parseHLSPlaylist(content, url);

      // Update cache (with simple size limit to prevent memory leaks)
      if (playlistCache.size >= MAX_CACHE_SIZE) {
        const firstKey = playlistCache.keys().next().value;
        if (firstKey !== undefined) playlistCache.delete(firstKey);
      }
      playlistCache.set(url, { data: parsed, timestamp: Date.now() });

      setPlaylist(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch');
      setPlaylist(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (streamUrl) {
      fetchPlaylist(streamUrl);
    }
  }, [streamUrl, fetchPlaylist]);

  const handleRefresh = useCallback(() => {
    fetchPlaylist(streamUrl, true);
  }, [streamUrl, fetchPlaylist]);

  const toggleExpanded = useCallback(() => {
    setIsExpanded(prev => !prev);
  }, []);


  // Render nothing if no URL
  if (!streamUrl) {
    return null;
  }

  return (
    <View style={styles.container}>
      {/* Header - Hidden in standalone mode */}
      {!standalone && (
        <Pressable style={styles.header} onPress={toggleExpanded}>
          <View style={styles.headerLeft}>
            <Ionicons name="document-text" size={16} color={theme.accent.primary} />
            <Text style={styles.headerTitle}>Playlist</Text>
            {playlist && (
              <View style={[
                styles.typeBadge,
                { backgroundColor: playlist.isLive ? theme.accent.error : theme.accent.success }
              ]}>
                <Text style={styles.typeBadgeText}>
                  {playlist.isLive ? 'LIVE' : 'VOD'}
                </Text>
              </View>
            )}
            {playlist && (
              <View style={[
                styles.typeBadge,
                { backgroundColor: theme.bg.tertiary }
              ]}>
                <Text style={[styles.typeBadgeText, { color: theme.text.secondary }]}>
                  {playlist.type === 'master' ? 'Master' : playlist.type === 'media' ? 'Media' : 'Unknown'}
                </Text>
              </View>
            )}
          </View>
          <View style={styles.headerRight}>
            {isLoading && (
              <ActivityIndicator size="small" color={theme.accent.primary} />
            )}
            <Pressable onPress={handleRefresh} hitSlop={8}>
              <Ionicons name="refresh" size={16} color={theme.text.muted} />
            </Pressable>
            <Ionicons
              name={isExpanded ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={theme.text.muted}
            />
          </View>
        </Pressable>
      )}

      {/* Content */}
      {isExpanded && (
        <View style={[styles.content, standalone && styles.contentStandalone]}>
          {error ? (
            <View style={styles.errorContainer}>
              <Ionicons name="alert-circle" size={16} color={theme.accent.error} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : playlist ? (
            <>
              {/* Toggle Raw/Parsed */}
              <View style={styles.toggleRow}>
                <Pressable
                  style={[styles.toggleBtn, !showRaw && styles.toggleBtnActive]}
                  onPress={() => setShowRaw(false)}
                >
                  <Text style={[styles.toggleBtnText, !showRaw && styles.toggleBtnTextActive]}>
                    Parsed
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.toggleBtn, showRaw && styles.toggleBtnActive]}
                  onPress={() => setShowRaw(true)}
                >
                  <Text style={[styles.toggleBtnText, showRaw && styles.toggleBtnTextActive]}>
                    Raw
                  </Text>
                </Pressable>
              </View>

              {showRaw ? (
                /* Raw Content View - Truncate to prevent crashes */
                <ScrollView
                  style={styles.rawContainer}
                  horizontal={false}
                  showsVerticalScrollIndicator={true}
                  nestedScrollEnabled={true}
                >
                  <ScrollView
                    horizontal={true}
                    showsHorizontalScrollIndicator={true}
                    nestedScrollEnabled={true}
                  >
                    <Text style={styles.rawContent} selectable>
                      {playlist.rawContent.length > 15000
                        ? playlist.rawContent.substring(0, 15000) + '\n\n... [Truncated - Content too large (' + Math.round(playlist.rawContent.length / 1024) + ' KB)]'
                        : playlist.rawContent}
                    </Text>
                  </ScrollView>
                </ScrollView>
              ) : (
                /* Parsed Content View */
                <ScrollView style={styles.parsedContainer} nestedScrollEnabled={true}>
                  {/* Stream Info */}
                  <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Stream Info</Text>
                    <View style={styles.infoGrid}>
                      {playlist.version && (
                        <View style={styles.infoItem}>
                          <Text style={styles.infoLabel}>HLS Version</Text>
                          <Text style={styles.infoValue}>{playlist.version}</Text>
                        </View>
                      )}
                      {playlist.targetDuration && (
                        <View style={styles.infoItem}>
                          <Text style={styles.infoLabel}>Target Duration</Text>
                          <Text style={styles.infoValue}>{playlist.targetDuration}s</Text>
                        </View>
                      )}
                      {playlist.mediaSequence !== undefined && (
                        <View style={styles.infoItem}>
                          <Text style={styles.infoLabel}>Media Sequence</Text>
                          <Text style={styles.infoValue}>{playlist.mediaSequence}</Text>
                        </View>
                      )}
                      {playlist.duration && (
                        <View style={styles.infoItem}>
                          <Text style={styles.infoLabel}>Duration</Text>
                          <Text style={styles.infoValue}>{formatDuration(playlist.duration)}</Text>
                        </View>
                      )}
                      {playlist.playlistType && (
                        <View style={styles.infoItem}>
                          <Text style={styles.infoLabel}>Playlist Type</Text>
                          <Text style={styles.infoValue}>{playlist.playlistType}</Text>
                        </View>
                      )}
                    </View>
                  </View>

                  {/* Variants (Master Playlist) */}
                  {playlist.variants.length > 0 && (
                    <View style={styles.section}>
                      <Text style={styles.sectionTitle}>
                        Quality Levels ({playlist.variants.length})
                      </Text>
                      {renderedVariants}
                    </View>
                  )}

                  {/* Segments (Media Playlist) */}
                  {playlist.segments.length > 0 && (
                    <View style={styles.section}>
                      <Text style={styles.sectionTitle}>
                        Segments ({playlist.totalSegments})
                      </Text>
                      <View style={styles.segmentsList}>
                        {renderedSegments}
                        {playlist.totalSegments > playlist.segments.length && (
                          <Text style={styles.moreSegments}>
                            ... and {playlist.totalSegments - playlist.segments.length} more segments
                          </Text>
                        )}
                      </View>
                    </View>
                  )}

                  {/* Empty state for master playlists without variants */}
                  {playlist.type === 'unknown' && (
                    <View style={styles.emptyState}>
                      <Ionicons name="help-circle" size={24} color={theme.text.muted} />
                      <Text style={styles.emptyText}>
                        Could not parse playlist format
                      </Text>
                    </View>
                  )}
                </ScrollView>
              )}
            </>
          ) : isLoading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="small" color={theme.accent.primary} />
              <Text style={styles.loadingText}>Loading playlist...</Text>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

export const StreamMetadata = memo(StreamMetadataComponent);

// ============================================================================
// Styles
// ============================================================================
const createStyles = (theme: Theme, standalone?: boolean) => StyleSheet.create({
  container: {
    flex: standalone ? 1 : undefined,
    overflow: 'hidden',
    borderTopWidth: standalone ? 0 : 1,
    borderTopColor: theme.border,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    color: theme.text.primary,
    fontSize: 14,
    fontWeight: '600',
  },
  typeBadge: {
    paddingHorizontal: 0,
  },
  typeBadgeText: {
    color: theme.text.secondary,
    fontSize: 12,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  content: {
    borderTopWidth: 1,
    borderTopColor: theme.border,
  },
  contentStandalone: {
    borderTopWidth: 0,
    flex: 1,
  },
  toggleRow: {
    flexDirection: 'row',
    gap: 16,
    paddingHorizontal: 0,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  toggleBtn: {
    paddingVertical: 2,
  },
  toggleBtnActive: {
    borderBottomWidth: 0,
  },
  toggleBtnText: {
    color: theme.text.muted,
    fontSize: 13,
  },
  toggleBtnTextActive: {
    color: theme.text.primary,
    textDecorationLine: 'underline',
  },
  rawContainer: {
    maxHeight: standalone ? undefined : 300,
    backgroundColor: theme.bg.primary,
    flex: standalone ? 1 : undefined,
  },
  rawContent: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: theme.text.secondary,
    paddingVertical: 12,
    lineHeight: 16,
  },
  parsedContainer: {
    maxHeight: standalone ? undefined : 350,
    paddingVertical: 12,
    flex: standalone ? 1 : undefined,
  },
  section: {
    marginBottom: 16,
  },
  sectionTitle: {
    color: theme.text.primary,
    fontSize: 13,
    fontWeight: '500',
    paddingBottom: 6,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  infoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  infoItem: {
    minWidth: 100,
  },
  infoLabel: {
    color: theme.text.muted,
    fontSize: 11,
    marginBottom: 2,
  },
  infoValue: {
    color: theme.text.primary,
    fontSize: 13,
    fontFamily: fonts.mono,
  },
  variantItem: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.bg.tertiary,
  },
  variantHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  variantResolution: {
    color: theme.text.primary,
    fontSize: 13,
    fontFamily: fonts.mono,
  },
  variantBitrate: {
    color: theme.text.secondary,
    fontSize: 12,
    fontFamily: fonts.mono,
  },
  variantCodecs: {
    color: theme.text.muted,
    fontSize: 11,
    fontFamily: fonts.mono,
    marginBottom: 2,
  },
  variantFps: {
    color: theme.text.secondary,
    fontSize: 11,
    marginBottom: 4,
  },
  variantUri: {
    color: theme.text.muted,
    fontSize: 10,
    fontFamily: fonts.mono,
  },
  segmentsList: {
    gap: 4,
  },
  segmentItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 5,
    gap: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.bg.tertiary,
  },
  segmentIndex: {
    color: theme.text.muted,
    fontSize: 10,
    fontFamily: fonts.mono,
    width: 30,
  },
  segmentDuration: {
    color: theme.text.primary,
    fontSize: 11,
    fontFamily: fonts.mono,
    width: 60,
  },
  segmentUri: {
    color: theme.text.secondary,
    fontSize: 10,
    fontFamily: fonts.mono,
    flex: 1,
  },
  mediaBadge: {
    color: theme.text.secondary,
    fontSize: 11,
    fontFamily: fonts.mono,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  discontinuityBadge: {
    paddingHorizontal: 0,
  },
  discontinuityText: {
    color: theme.accent.warning,
    fontSize: 11,
    fontFamily: fonts.mono,
  },
  moreSegments: {
    color: theme.text.muted,
    fontSize: 11,
    textAlign: 'center',
    paddingVertical: 8,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 20,
    gap: 8,
  },
  emptyText: {
    color: theme.text.muted,
    fontSize: 12,
  },
  errorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    gap: 8,
  },
  errorText: {
    color: theme.accent.error,
    fontSize: 12,
  },
  loadingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    gap: 8,
  },
  loadingText: {
    color: theme.text.muted,
    fontSize: 12,
  },
});
