#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum RecoveryErrorCode {
    InvalidRequest = 0x1_u8,
    Unauthorized = 0x2_u8,
    UnknownMarket = 0x3_u8,
    CursorAhead = 0x4_u8,
    CursorExpired = 0x5_u8,
    Unavailable = 0x6_u8,
    #[default]
    NullVal = 0xff_u8,
}
impl From<u8> for RecoveryErrorCode {
    #[inline]
    fn from(v: u8) -> Self {
        match v {
            0x1_u8 => Self::InvalidRequest,
            0x2_u8 => Self::Unauthorized,
            0x3_u8 => Self::UnknownMarket,
            0x4_u8 => Self::CursorAhead,
            0x5_u8 => Self::CursorExpired,
            0x6_u8 => Self::Unavailable,
            _ => Self::NullVal,
        }
    }
}
impl From<RecoveryErrorCode> for u8 {
    #[inline]
    fn from(v: RecoveryErrorCode) -> Self {
        match v {
            RecoveryErrorCode::InvalidRequest => 0x1_u8,
            RecoveryErrorCode::Unauthorized => 0x2_u8,
            RecoveryErrorCode::UnknownMarket => 0x3_u8,
            RecoveryErrorCode::CursorAhead => 0x4_u8,
            RecoveryErrorCode::CursorExpired => 0x5_u8,
            RecoveryErrorCode::Unavailable => 0x6_u8,
            RecoveryErrorCode::NullVal => 0xff_u8,
        }
    }
}
impl core::str::FromStr for RecoveryErrorCode {
    type Err = ();

    #[inline]
    fn from_str(v: &str) -> core::result::Result<Self, Self::Err> {
        match v {
            "InvalidRequest" => Ok(Self::InvalidRequest),
            "Unauthorized" => Ok(Self::Unauthorized),
            "UnknownMarket" => Ok(Self::UnknownMarket),
            "CursorAhead" => Ok(Self::CursorAhead),
            "CursorExpired" => Ok(Self::CursorExpired),
            "Unavailable" => Ok(Self::Unavailable),
            _ => Ok(Self::NullVal),
        }
    }
}
impl core::fmt::Display for RecoveryErrorCode {
    #[inline]
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::InvalidRequest => write!(f, "InvalidRequest"),
            Self::Unauthorized => write!(f, "Unauthorized"),
            Self::UnknownMarket => write!(f, "UnknownMarket"),
            Self::CursorAhead => write!(f, "CursorAhead"),
            Self::CursorExpired => write!(f, "CursorExpired"),
            Self::Unavailable => write!(f, "Unavailable"),
            Self::NullVal => write!(f, "NullVal"),
        }
    }
}
