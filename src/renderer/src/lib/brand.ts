/** 构建时注入的品牌信息（通过 APP_NAME / APP_DESCRIPTION / BRAND 环境变量切换） */
export const APP_NAME = __APP_NAME__
export const APP_DESCRIPTION = __APP_DESCRIPTION__
export const IS_BRAND_B = __BRAND__ === 'b'
