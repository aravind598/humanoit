# Attach a decoration to a garment

In **Clothing**, select a rigid project object, choose **Attach to surface**, then click a face on a visible project garment. With the keyboard, move the marker with the arrow keys (Shift moves faster) and press Enter. Escape cancels. The object does not move when attached. **Detach from surface** removes only the link, also when the garment can no longer be followed. Each is one Undo step. An assistant uses `humanoit_attach_decoration`.

Limits: one garment face per object, with no chains, snapping or clearance check. Detach before removing, duplicating, resetting or rescaling a linked object; its garment is protected the same way. An object that cannot be placed, after a source change or on a collapsed face, is hidden and Clothing shows **Attachment unavailable**. Mesh or rig export and single-garment saving refuse a linked object. Older versions refuse to open a project that has a link.
