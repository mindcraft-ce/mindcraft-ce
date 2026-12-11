// Profile values override global settings; keep the same limits for capture and requests.
export function visionSettings(profile = {}, settings = {}) {
    return {
        buildingTools: Boolean(profile.building_tools ?? settings.building_tools ?? false),
        nativeVision: Boolean(settings.allow_vision && (profile.native_vision ?? settings.native_vision ?? false)),
        maxContextImages: profile.max_context_images ?? settings.max_context_images ?? 4,
        width: profile.vision_image_width ?? settings.vision_image_width ?? 800,
        height: profile.vision_image_height ?? settings.vision_image_height ?? 512,
        quality: profile.vision_image_quality ?? settings.vision_image_quality ?? 85,
    };
}
