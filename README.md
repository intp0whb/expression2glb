# Depth Mesh Three.js Exporter

This tool migrates the Unity `DepthVisualizerSingle.GenerateMesh()` pipeline to a Node + Three.js workflow.

It takes four PNG inputs:

- `blended_head.png`: face texture / blended head image
- `depth_map.png`: grayscale depth map
- `canny.png`: depth edge map
- `mask.png`: white face mask, black background

It outputs one GLB file containing a vertex-colored mesh.

## Install

```bash
npm install
```

## Run

Masked mode, using original image, depth map, canny map, and mask:

```bash
npm run build:mesh -- \
  --original inputs/blended_head.png \
  --depth inputs/depth_map.png \
  --canny inputs/canny.png \
  --mask inputs/mask.png \
  --output outputs/depth_face.glb
```

Simple mode, using only original image and depth map:

```bash
npm run build:mesh -- \
  --mode simple \
  --original inputs/blended_head.png \
  --depth inputs/depth_map.png \
  --output outputs/depth_face_simple.glb
```

## Main Options

- `--mode masked`: default mode. Uses original, depth, canny, and mask.
- `--mode simple`: uses only original and depth. Builds a full rectangular depth-relief mesh with the original image as texture.
- If the depth map size does not match the original image, it is resized to the original image size before mesh generation.
- `--width 2`: final mesh width in world units.
- `--depthScale 0.65`: final depth extrusion after depth normalization.
- `--depthStrength 0.65`: alias of `--depthScale`. Larger values make depth layers more pronounced; smaller values make the mesh flatter.
- `--step 2`: pixel sampling step. Use `1` for more detail, `2` or `4` for cleaner lighter meshes.
- `--smoothRadius 1`: depth smoothing radius inside the mask.
- `--cutByCanny false`: optional. Keep this `false` for normal face/hair edge maps; set `true` only if canny is a real depth discontinuity map.
- `--invertDepth false`: use `true` if the face is pushed in instead of out.
- `--flipY true`: matches Unity-style bottom-left image sampling.
- `--maxTriangleDepthDelta 0.2`: skips faces across sharp local depth jumps, which prevents folded clumps.
- `--maskThreshold 0.5`: grayscale threshold for mask membership.
- `--edgeThreshold 0.5`: grayscale threshold for canny/depth edge membership.

## Pipeline

1. Load the four PNG inputs.
2. Sample images using Unity-style bottom-left coordinates by default.
3. Read depth only inside the mask and normalize it to `0..1`.
4. Smooth depth inside the mask to reduce noisy spikes.
5. Convert sampled mask pixels into mesh vertices:
   - X/Y are centered into a fixed world-space rectangle.
   - Z is normalized depth multiplied by `depthScale`.
   - Mask boundary vertices are flattened to zero depth so the silhouette does not curl.
6. Generate UVs from the original image coordinates.
7. Skip triangles that cross large local depth jumps. Canny cutting is optional and off by default.
8. Recalculate normals.
9. Write a GLB with embedded original PNG texture, UVs, normals, and vertex colors.

## Notes

The output GLB is vertex-colored, so import it with a material or viewer that supports glTF vertex colors.
"# expression2glb" 
