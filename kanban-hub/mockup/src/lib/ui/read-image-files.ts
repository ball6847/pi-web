export function readImageFilesAsDataUrls(files: FileList): Promise<string[]> {
  return Promise.all(
    [...files].map(
      (file) =>
        new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the image file"));
          reader.onabort = () => reject(new Error("Reading the image file was aborted"));
          reader.readAsDataURL(file);
        }),
    ),
  );
}
