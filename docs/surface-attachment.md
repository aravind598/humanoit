# Attach a decoration to a garment

In **Clothing**, select a rigid project object, choose **Attach to surface**, then click a face on a visible project garment. With the keyboard, move the marker with the arrow keys (Shift moves faster) and press Enter. Escape cancels. The object does not move when attached. **Detach from surface** removes only the link, also when the garment can no longer be followed. Each is one Undo step. An assistant uses `humanoit_attach_decoration`.

## Limitations

- One garment face per object, with no chains. There is no snapping and no clearance check against cloth or body.
- Detach before removing, duplicating, resetting or rescaling a linked object. Its garment is protected the same way.
- If either source changes or the face collapses, the object is hidden and Clothing shows **Attachment unavailable**. Detach and attach again.
- Cached motion, mesh or rig export and single-garment saving do not carry the link: the object is withheld or the action refused.
- Older versions refuse to open a project that has a link.
