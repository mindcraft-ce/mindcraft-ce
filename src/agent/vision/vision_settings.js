import { cameraIsFair } from '../fairplay/vision_rule.js';

// Profile values override global settings. Every limit is checked here, once,
// so the camera and model requests can use the values as given: a number out
// of range is clamped, anything else falls back to the default.
const clamp = (value, min, max, fallback) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const count = (value, min, max, fallback) => Number.isInteger(value) ? clamp(value, min, max, fallback) : fallback;

/**
 * Whether the agent has a camera: `allow_vision` is on, and fair play does not limit what the bot sees, since the
 * camera draws dark places lit (fairplay/vision_rule.js).
 */
export function hasCamera(profile = {}, settings = {}) {
    return Boolean(settings.allow_vision) && cameraIsFair(profile, settings);
}

export function visionSettings(profile = {}, settings = {}) {
    const inspections = profile.max_context_building_inspections ?? settings.max_context_building_inspections ?? 2;
    return {
        buildingTools: Boolean(profile.building_tools ?? settings.building_tools ?? false),
        nativeVision: Boolean(profile.native_vision ?? settings.native_vision ?? false) && hasCamera(profile, settings),
        maxContextImages: count(profile.max_context_images ?? settings.max_context_images ?? 4, 0, 8, 4),
        // Out of range falls back rather than clamping, as documented.
        maxContextBuildingInspections: Number.isInteger(inspections) && inspections >= 0 && inspections <= 20 ? inspections : 2,
        width: clamp(profile.vision_image_width ?? settings.vision_image_width ?? 800, 128, 1600, 800),
        height: clamp(profile.vision_image_height ?? settings.vision_image_height ?? 512, 128, 1024, 512),
        quality: clamp(profile.vision_image_quality ?? settings.vision_image_quality ?? 85, 1, 100, 85),
    };
}
