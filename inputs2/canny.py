import tkinter as tk
from tkinter import filedialog, messagebox
from PIL import Image, ImageTk
import cv2
import numpy as np


class CannyApp:
    def __init__(self, root):
        self.root = root
        self.root.title("Canny 预处理器")
        self.root.geometry("1100x650")

        self.input_image = None          # OpenCV BGR
        self.output_image = None         # OpenCV BGR
        self.input_path = None

        self.build_ui()

    def build_ui(self):
        top_frame = tk.Frame(self.root)
        top_frame.pack(fill=tk.X, padx=10, pady=10)

        tk.Button(
            top_frame,
            text="打开图片",
            command=self.open_image,
            width=12
        ).pack(side=tk.LEFT, padx=5)

        tk.Button(
            top_frame,
            text="保存结果",
            command=self.save_image,
            width=12
        ).pack(side=tk.LEFT, padx=5)

        tk.Label(top_frame, text="低阈值").pack(side=tk.LEFT, padx=(30, 5))

        self.low_slider = tk.Scale(
            top_frame,
            from_=0,
            to=255,
            orient=tk.HORIZONTAL,
            command=lambda x: self.update_canny()
        )
        self.low_slider.set(100)
        self.low_slider.pack(side=tk.LEFT)

        tk.Label(top_frame, text="高阈值").pack(side=tk.LEFT, padx=(30, 5))

        self.high_slider = tk.Scale(
            top_frame,
            from_=0,
            to=255,
            orient=tk.HORIZONTAL,
            command=lambda x: self.update_canny()
        )
        self.high_slider.set(200)
        self.high_slider.pack(side=tk.LEFT)

        self.size_label = tk.Label(top_frame, text="未加载图片")
        self.size_label.pack(side=tk.RIGHT, padx=10)

        image_frame = tk.Frame(self.root)
        image_frame.pack(fill=tk.BOTH, expand=True, padx=10, pady=10)

        left_frame = tk.Frame(image_frame)
        left_frame.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)

        right_frame = tk.Frame(image_frame)
        right_frame.pack(side=tk.RIGHT, fill=tk.BOTH, expand=True)

        tk.Label(left_frame, text="输入图像").pack()
        tk.Label(right_frame, text="Canny 输出").pack()

        self.input_label = tk.Label(left_frame, bg="#222")
        self.input_label.pack(fill=tk.BOTH, expand=True, padx=5, pady=5)

        self.output_label = tk.Label(right_frame, bg="#222")
        self.output_label.pack(fill=tk.BOTH, expand=True, padx=5, pady=5)

    def open_image(self):
        path = filedialog.askopenfilename(
            title="选择图片",
            filetypes=[
                ("Image Files", "*.png *.jpg *.jpeg *.bmp *.webp"),
                ("All Files", "*.*")
            ]
        )

        if not path:
            return

        img = cv2.imread(path, cv2.IMREAD_COLOR)

        if img is None:
            messagebox.showerror("错误", "图片读取失败")
            return

        self.input_path = path
        self.input_image = img
        self.update_canny()

    def update_canny(self):
        if self.input_image is None:
            return

        low = int(self.low_slider.get())
        high = int(self.high_slider.get())

        if low > high:
            low, high = high, low

        gray = cv2.cvtColor(self.input_image, cv2.COLOR_BGR2GRAY)

        edges = cv2.Canny(
            gray,
            threshold1=low,
            threshold2=high
        )

        # 输出保持和输入宽高一致，并转为 3 通道
        self.output_image = cv2.cvtColor(edges, cv2.COLOR_GRAY2BGR)

        h, w = self.input_image.shape[:2]
        oh, ow = self.output_image.shape[:2]

        self.size_label.config(
            text=f"输入: {w}x{h} | 输出: {ow}x{oh}"
        )

        self.show_images()

    def show_images(self):
        self.show_cv_image(self.input_image, self.input_label)
        self.show_cv_image(self.output_image, self.output_label)

    def show_cv_image(self, cv_img, label):
        if cv_img is None:
            return

        label_width = label.winfo_width()
        label_height = label.winfo_height()

        if label_width <= 1:
            label_width = 500
        if label_height <= 1:
            label_height = 500

        img_rgb = cv2.cvtColor(cv_img, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(img_rgb)

        img_w, img_h = pil_img.size
        scale = min(label_width / img_w, label_height / img_h)

        new_w = int(img_w * scale)
        new_h = int(img_h * scale)

        resized = pil_img.resize((new_w, new_h), Image.LANCZOS)

        tk_img = ImageTk.PhotoImage(resized)

        label.config(image=tk_img)
        label.image = tk_img

    def save_image(self):
        if self.output_image is None:
            messagebox.showwarning("提示", "请先打开图片")
            return

        path = filedialog.asksaveasfilename(
            title="保存 Canny 结果",
            defaultextension=".png",
            filetypes=[
                ("PNG", "*.png"),
                ("JPG", "*.jpg"),
                ("JPEG", "*.jpeg"),
                ("BMP", "*.bmp")
            ]
        )

        if not path:
            return

        success = cv2.imwrite(path, self.output_image)

        if success:
            messagebox.showinfo("完成", f"已保存到：\n{path}")
        else:
            messagebox.showerror("错误", "保存失败")


if __name__ == "__main__":
    root = tk.Tk()
    app = CannyApp(root)
    root.mainloop()